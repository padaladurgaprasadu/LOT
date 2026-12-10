// app/api/swarm/route.ts
import { NextResponse } from 'next/server';
import OpenAI from 'openai';
import {
  LOT_DOMAIN_AGENTS,
  planAgentSwarmPipeline,
  AgentId,
} from '@/lib/lotSwarmOrchestrator';
import { generateAiderRepoMap, WorkspaceFile } from '@/lib/repoMap';
import { enforceStrictApiSecurity } from '@/lib/platform/security';
import {
  NIM_BASE_URL,
  NIM_CODING_CANDIDATES,
  VERIFIED_NIM_MODELS,
  getNimApiKeyPool,
} from '@/lib/intelligence/nimCatalog';

export const runtime = 'nodejs';

type SwarmProvider = 'local' | 'nvidia' | 'openrouter' | 'groq';

function resolveSwarmClient(): { client: OpenAI; provider: SwarmProvider } | null {
  const localUrl =
    process.env.LOCAL_LLM_URL ||
    process.env.OLLAMA_BASE_URL ||
    (process.env.OFFLINE_MODE === 'true' ? 'http://127.0.0.1:11434/v1' : null);

  if (localUrl) {
    return {
      provider: 'local',
      client: new OpenAI({
        baseURL: localUrl,
        apiKey: 'ollama',
      }),
    };
  }

  const nimKey = getNimApiKeyPool()[0];
  if (nimKey) {
    return {
      provider: 'nvidia',
      client: new OpenAI({
        baseURL: NIM_BASE_URL,
        apiKey: nimKey,
      }),
    };
  }

  if (process.env.OPENROUTER_API_KEY) {
    return {
      provider: 'openrouter',
      client: new OpenAI({
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey: process.env.OPENROUTER_API_KEY,
      }),
    };
  }

  if (process.env.GROQ_API_KEY) {
    return {
      provider: 'groq',
      client: new OpenAI({
        baseURL: 'https://api.groq.com/openai/v1',
        apiKey: process.env.GROQ_API_KEY,
      }),
    };
  }

  return null;
}

function getCandidateModelsForProvider(
  provider: SwarmProvider,
  preferredModel: string
): string[] {
  if (provider === 'local') {
    return [process.env.LOCAL_LLM_MODEL || 'qwen2.5-coder:7b'];
  }
  if (provider === 'nvidia') {
    return Array.from(
      new Set([
        preferredModel,
        ...NIM_CODING_CANDIDATES,
        'qwen/qwen3-coder-480b-a35b-instruct',
        'deepseek-ai/deepseek-v3',
        VERIFIED_NIM_MODELS.EVERYDAY_FAST,
      ])
    );
  }
  if (provider === 'openrouter') {
    return ['meta-llama/llama-3.3-70b-instruct', 'deepseek/deepseek-chat-v3-0324:free'];
  }
  return ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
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
    const security = await enforceStrictApiSecurity(req, {
      routeTag: 'swarm',
      requireAuth: true,
      authRpm: 15,
    });
    if (!security.ok) {
      return security.response;
    }

    const body = await req.json().catch(() => null);
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    const files = (body?.files || {}) as Record<string, WorkspaceFile>;
    const selectedAgents = Array.isArray(body?.selectedAgents)
      ? (body.selectedAgents as AgentId[])
      : ([] as AgentId[]);

    if (!prompt) {
      return NextResponse.json(
        { error: 'Prompt is required for swarm orchestration.' },
        { status: 400, headers: security.rateHeaders }
      );
    }

    const resolved = resolveSwarmClient();
    if (!resolved) {
      return NextResponse.json(
        {
          error:
            'No AI provider configured for Swarm execution. Set NVIDIA_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, or LOCAL_LLM_URL.',
        },
        { status: 503, headers: security.rateHeaders }
      );
    }

    const pipeline = planAgentSwarmPipeline(prompt, selectedAgents);
    const { repoMapString } = generateAiderRepoMap(files, prompt);

    const { client, provider } = resolved;
    const encoder = new TextEncoder();

    const sendSse = (
      controller: ReadableStreamDefaultController<Uint8Array>,
      payload: Record<string, unknown>
    ) => {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
    };

    const stream = new ReadableStream({
      async start(controller) {
        let sharedSwarmBus = '';

        try {
          for (let i = 0; i < pipeline.length; i++) {
            const agentId = pipeline[i];
            const agent = LOT_DOMAIN_AGENTS[agentId] || LOT_DOMAIN_AGENTS.lot_code_lead;
            const nextAgent = pipeline[i + 1]
              ? LOT_DOMAIN_AGENTS[pipeline[i + 1]].name
              : 'User Workspace';

            sendSse(controller, {
              type: 'agent_start',
              agentId,
              agentName: agent.name,
              badge: agent.badge,
              nextAgent,
              provider,
            });

            let currentAgentOutput = '';
            const candidateModels = getCandidateModelsForProvider(provider, agent.preferredModel);

            let agentSucceeded = false;
            let succeededModel = '';
            let lastError = 'All candidate models failed.';

            for (const modelCandidate of candidateModels) {
              try {
                const res = await client.chat.completions.create({
                  model: modelCandidate,
                  temperature: agent.temperature,
                  max_tokens: 2200,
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
                });

                for await (const chunk of res) {
                  const delta = chunk.choices?.[0]?.delta?.content || '';
                  if (delta) {
                    currentAgentOutput += delta;
                    sendSse(controller, {
                      type: 'delta',
                      agentId,
                      delta,
                    });
                  }
                }

                if (currentAgentOutput.trim().length > 0) {
                  agentSucceeded = true;
                  succeededModel = modelCandidate;
                  break;
                }
                lastError = `Model ${modelCandidate} returned empty output.`;
              } catch (err: any) {
                lastError = err?.message || `Model ${modelCandidate} request failed.`;
                continue;
              }
            }

            if (!agentSucceeded) {
              sendSse(controller, {
                type: 'error',
                agentId,
                agentName: agent.name,
                message: `${agent.name} failed across all candidate models: ${lastError}`,
              });
            } else {
              sendSse(controller, {
                type: 'agent_done',
                agentId,
                agentName: agent.name,
                model: succeededModel,
                provider,
              });
            }

            sharedSwarmBus += `\n--- OUTPUT FROM ${agent.name} ---\n${currentAgentOutput.slice(
              -3500
            )}\n`;
          }

          sendSse(controller, { type: 'done', pipeline });
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        } catch (streamErr: any) {
          sendSse(controller, {
            type: 'error',
            message: streamErr?.message || 'Swarm stream terminated unexpectedly.',
          });
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...security.rateHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Swarm execution failed' },
      { status: 500 }
    );
  }
}
