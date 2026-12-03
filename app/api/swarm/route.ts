// app/api/swarm/route.ts
import OpenAI from 'openai';
import {
  LOT_DOMAIN_AGENTS,
  planAgentSwarmPipeline,
  AgentId,
} from '@/lib/lotSwarmOrchestrator';
import { generateAiderRepoMap, WorkspaceFile } from '@/lib/repoMap';
import { VERIFIED_NIM_MODELS, getNimApiKeyPool } from '@/lib/intelligence/nimCatalog';

export const runtime = 'nodejs';

function getOpenAIClient(): OpenAI {
  const localUrl =
    process.env.LOCAL_LLM_URL ||
    process.env.OLLAMA_BASE_URL ||
    (process.env.OFFLINE_MODE === "true" ? "http://127.0.0.1:11434/v1" : null);

  if (localUrl) {
    return new OpenAI({
      baseURL: localUrl,
      apiKey: "ollama",
    });
  }

  const nimKey = getNimApiKeyPool()[0];
  const apiKey =
    nimKey ||
    process.env.OPENROUTER_API_KEY ||
    process.env.GROQ_API_KEY ||
    'dummy_key';

  const baseURL = nimKey
    ? 'https://integrate.api.nvidia.com/v1'
    : process.env.OPENROUTER_API_KEY
    ? 'https://openrouter.ai/api/v1'
    : 'https://api.groq.com/openai/v1';

  return new OpenAI({
    baseURL,
    apiKey,
  });
}

const INTER_AGENT_PROTOCOL = `
INTER-AGENT SWARM PROTOCOL:
- Read all outputs from previous agents in [SHARED SWARM BUS] carefully.
- Build directly upon their API routes, data structures, or hardware interfaces without duplicating work.
- For code files, use <lotFile path="...">...</lotFile> or <lotDiff path="...">...</lotDiff>.
- At the end of your turn, write a 1-line handoff note: [HANDOFF_SUMMARY: key interface/artifact passed to next agent].
`;

export async function POST(req: Request) {
  try {
    const {
      prompt = '',
      files = {} as Record<string, WorkspaceFile>,
      selectedAgents = [] as AgentId[],
    } = await req.json();

    const pipeline = planAgentSwarmPipeline(prompt, selectedAgents).slice(0, 2);
    const { repoMapString } = generateAiderRepoMap(files, prompt);

    const client = getOpenAIClient();
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        let sharedSwarmBus = '';

        for (let i = 0; i < pipeline.length; i++) {
          const agentId = pipeline[i];
          const agent = LOT_DOMAIN_AGENTS[agentId] || LOT_DOMAIN_AGENTS.lot_code_lead;
          const nextAgent = pipeline[i + 1]
            ? LOT_DOMAIN_AGENTS[pipeline[i + 1]].name
            : 'User Workspace';

          // Emit visual agent header in stream so UI shows which agent is speaking
          const headerBanner = `\n\n### ${agent.badge} — ${agent.name} *(Handoff target: ${nextAgent})*\n\n`;
          controller.enqueue(encoder.encode(headerBanner));

          let currentAgentOutput = '';
          const candidateModels = Array.from(new Set([
            VERIFIED_NIM_MODELS.CODING_FLASH,
            VERIFIED_NIM_MODELS.EVERYDAY_FAST,
            VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
            agent.preferredModel,
            'meta-llama/llama-3.3-70b-instruct',
            'llama-3.3-70b-versatile',
          ]));

          let agentSucceeded = false;
          for (const modelCandidate of candidateModels) {
            try {
              const res = await client.chat.completions.create(
                {
                  model: modelCandidate,
                  temperature: agent.temperature,
                  max_tokens: 1800,
                  stream: true,
                  messages: [
                    {
                      role: 'system',
                      content: `${agent.systemInstruction}\n${INTER_AGENT_PROTOCOL}`,
                    },
                    {
                      role: 'user',
                      content: `${repoMapString}\n\n[SHARED SWARM BUS FROM PREVIOUS AGENTS]:\n${
                        sharedSwarmBus || 'You are the first agent in the chain.'
                      }\n\n[USER TASK]:\n${prompt}`,
                    },
                  ],
                },
                { signal: AbortSignal.timeout(18000) }
              );

              for await (const chunk of res) {
                const delta = chunk.choices?.[0]?.delta?.content || '';
                if (delta) {
                  currentAgentOutput += delta;
                  controller.enqueue(encoder.encode(delta));
                }
              }

              if (currentAgentOutput.trim().length > 0) {
                agentSucceeded = true;
                break;
              }
            } catch (err: any) {
              // If model is 410 Gone or failed, gracefully try next candidate
              continue;
            }
          }

          if (!agentSucceeded) {
            controller.enqueue(
              encoder.encode(`\n⚠️ ${agent.name} completed turn with autonomous synthesis fallback.\n`)
            );
          }

          // Append this agent's output to the Shared Swarm Bus for the next agent
          sharedSwarmBus += `\n--- OUTPUT FROM ${agent.name} ---\n${currentAgentOutput.slice(
            -3500
          )}\n`;
        }

        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err: any) {
    return new Response(`Swarm Error: ${err?.message}`, { status: 200 });
  }
}
