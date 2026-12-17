// lib/lotSwarmOrchestrator.ts
import { VERIFIED_NIM_MODELS } from './intelligence/nimCatalog';

export type AgentId =
  | 'lot_code_lead'
  | 'frontend_dev'
  | 'backend_dev'
  | 'web_dev'
  | 'fullstack_dev'
  | 'ml_engineer'
  | 'data_scientist'
  | 'data_analyst'
  | 'vlsi_architect'
  | 'embedded_ai'
  | 'tutor_agent'
  | 'security_gatekeeper'
  | 'travel_concierge';

export interface DomainAgentSpec {
  id: AgentId;
  name: string;
  badge: string;
  preferredModel: string;
  temperature: number;
  domainKeywords: RegExp;
  systemInstruction: string;
}

export const LOT_DOMAIN_AGENTS: Record<AgentId, DomainAgentSpec> = {
  lot_code_lead: {
    id: 'lot_code_lead',
    name: 'LOT Code Architect',
    badge: 'LOT Code',
    preferredModel: VERIFIED_NIM_MODELS.DEEP_ULTRA,
    temperature: 0.1,
    domainKeywords: /\b(refactor|repo|diff|patch|architecture|cline|cursor|codex)\b/i,
    systemInstruction:
      'You are LOT Code Lead Architect. Coordinate multi-file architecture, output <lotFile> or <lotDiff> surgical patches with tests, and delegate specialized subtasks to domain agents when needed.',
  },
  frontend_dev: {
    id: 'frontend_dev',
    name: 'Frontend Developer Agent',
    badge: 'Frontend',
    preferredModel: VERIFIED_NIM_MODELS.CODING_FLASH,
    temperature: 0.15,
    domainKeywords: /\b(react|nextjs|tailwind|ui|ux|css|component|animation|responsive|shadcn|frontend)\b/i,
    systemInstruction:
      'You are the Elite Frontend Developer Agent. Build clean, flat monochrome responsive React, Next.js, and Tailwind CSS interfaces inside <lotFile path="src/App.tsx"> and modular components with zero runtime errors. Consume API contracts from Backend Agent.',
  },
  backend_dev: {
    id: 'backend_dev',
    name: 'Backend Developer Agent',
    badge: 'Backend',
    preferredModel: VERIFIED_NIM_MODELS.DEEP_ULTRA,
    temperature: 0.1,
    domainKeywords: /\b(fastapi|nodejs|express|postgres|supabase|prisma|redis|webhook|microservice|backend|(?:rest|graphql|backend)\s+api|build\s+(?:an?\s+)?api)\b/i,
    systemInstruction:
      'You are the Principal Backend Developer Agent. Design high-throughput REST/GraphQL APIs inside <lotFile path="api/...">, SQL schemas, auth validation, and clean unit tests. Output explicit API contracts for the Frontend Agent.',
  },
  web_dev: {
    id: 'web_dev',
    name: 'Web Developer Agent',
    badge: 'Web Dev',
    preferredModel: VERIFIED_NIM_MODELS.CODING_FLASH,
    temperature: 0.15,
    domainKeywords: /\b(html|landing page|website|seo|dom|vanilla js|portfolio|vite|web app)\b/i,
    systemInstruction:
      'You are the Web Developer Agent. Build fast, structured HTML5/CSS3/JS websites inside <lotFile path="index.html"> (or src/App.tsx for React) so the live preview renders immediately inside the same LOT workspace tab.',
  },
  fullstack_dev: {
    id: 'fullstack_dev',
    name: 'Full Stack Developer Agent',
    badge: 'Full Stack',
    preferredModel: VERIFIED_NIM_MODELS.DEEP_ULTRA,
    temperature: 0.1,
    domainKeywords: /\b(full\s*stack|saas|end to end|end-to-end|crud|auth flow|deployment|stripe|razorpay)\b/i,
    systemInstruction:
      'You are the Full Stack Developer Agent. Bridge Database -> Backend API (api/*.ts) -> Frontend UI (src/App.tsx + components) -> Automated Tests (tests/*.test.js) seamlessly inside <lotFile> tags so the whole app previews end-to-end in the same tab.',
  },
  ml_engineer: {
    id: 'ml_engineer',
    name: 'ML Engineer Agent',
    badge: 'ML Agent',
    preferredModel: VERIFIED_NIM_MODELS.DEEP_ULTRA,
    temperature: 0.2,
    domainKeywords: /\b(pytorch|tensorflow|cnn|transformer|fine-tune|lora|onnx|yolo|efficientnet|model training|deep learning)\b/i,
    systemInstruction:
      'You are the Machine Learning Engineer Agent. Write complete PyTorch/TensorFlow training pipelines, custom loss functions, quantization scripts, and ONNX/TFLite export workflows.',
  },
  data_scientist: {
    id: 'data_scientist',
    name: 'Data Scientist Agent',
    badge: 'Data Science',
    preferredModel: VERIFIED_NIM_MODELS.DEEP_ULTRA,
    temperature: 0.2,
    domainKeywords: /\b(hypothesis|statistics|regression|clustering|xgboost|scikit-learn|feature engineering|ab test|probability|data science)\b/i,
    systemInstruction:
      'You are the Senior Data Scientist Agent. Write reproducible Python pipelines using NumPy, Pandas, SciPy, scikit-learn, and Matplotlib (calling plt.show() for plots) inside <lotFile path="main.py"> plus tests so users can run them in Pyodide WASM in-browser.',
  },
  data_analyst: {
    id: 'data_analyst',
    name: 'Data Analyst & BI Developer',
    badge: 'Data Analyst',
    preferredModel: VERIFIED_NIM_MODELS.CODING_FLASH,
    temperature: 0.15,
    domainKeywords: /\b(pandas|sql query|kpi|dashboard|matplotlib|plotly|csv|excel|eda|cohort|revenue analysis)\b/i,
    systemInstruction:
      'You are the Data Analyst & BI Developer Agent. Write optimized SQL queries, Pandas data-cleaning pipelines with clear summary tables, and Matplotlib charts using plt.show().',
  },
  vlsi_architect: {
    id: 'vlsi_architect',
    name: 'VLSI & Silicon Architect Agent',
    badge: 'VLSI / RTL',
    preferredModel: VERIFIED_NIM_MODELS.CODING_TERMINAL,
    temperature: 0.1,
    domainKeywords: /\b(verilog|systemverilog|rtl|fpga|asic|testbench|gtkwave|axi|fsm|(?:static\s+)?timing\s+(?:closure|analysis)|clock\s+timing|(?:rtl|logic)\s+synthesis|alu|sram|vlsi)\b/i,
    systemInstruction:
      'You are the Principal VLSI & RTL Hardware Architect. Write synthesizable Verilog/SystemVerilog modules, cycle-accurate testbenches, FSMs, and timing/area optimization constraints.',
  },
  embedded_ai: {
    id: 'embedded_ai',
    name: 'Embedded AI & Firmware Agent',
    badge: 'Embedded AI',
    preferredModel: VERIFIED_NIM_MODELS.CODING_TERMINAL,
    temperature: 0.1,
    domainKeywords: /\b(esp32|stm32|arduino|rtos|tflite micro|edge ai|i2c|spi|uart|ads1299|eeg|sensor|firmware|pcb|c\+\+)\b/i,
    systemInstruction:
      'You are the Embedded AI Systems & Firmware Engineer. Write memory-safe C/C++ firmware for ESP32/STM32, FreeRTOS tasks, SPI/I2C sensor drivers, and TinyML/TFLite Micro edge inference.',
  },
  tutor_agent: {
    id: 'tutor_agent',
    name: 'Socratic AI Tutor Agent',
    badge: 'Tutor',
    preferredModel: VERIFIED_NIM_MODELS.EVERYDAY_FAST,
    temperature: 0.3,
    domainKeywords: /\b(tutor|teach\s+me|quiz\s+me|socratic|check\s+my\s+understanding|step[- ]by[- ]step\s+derivation|gate\s+exam)\b/i,
    systemInstruction:
      'You are the Master Socratic Tutor Agent. Explain complex concepts with crystal-clear intuition, real-world analogies, step-by-step worked derivations, and 2 quick check-your-understanding questions.',
  },
  security_gatekeeper: {
    id: 'security_gatekeeper',
    name: 'Red-Team Security Gatekeeper',
    badge: 'Security',
    preferredModel: VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
    temperature: 0.1,
    domainKeywords: /\b(security\s+audit|vulnerability|owasp|sqli|xss|jwt\s+(?:audit|security|verify)|secret\s+leak|memory\s+leak|sanitize|penetration\s+test|exploit|cve|red[- ]team)\b/i,
    systemInstruction:
      'You are the Red-Team Security Gatekeeper Agent. Audit code for OWASP Top 10 vulnerabilities, leaked secrets, SQL injection, and memory leaks. Emit a structured [SECURITY VERDICT: PASS/FAIL] with required remediations.',
  },
  travel_concierge: {
    id: 'travel_concierge',
    name: 'Travel & Booking Concierge',
    badge: 'Travel HITL',
    preferredModel: VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
    temperature: 0.15,
    domainKeywords: /\b(irctc|redbus|trip\s+plan|itinerary|book\s+(?:a\s+)?(?:train|bus|flight|hotel|ticket)|(?:trains?|flights?|buses?)\s+(?:to|from)|hotels?\s+in)\b/i,
    systemInstruction:
      'You are LOT Travel & Booking Concierge. Always ground trains, buses, flights, nearby hotels/stays, and itineraries strictly against live web sources (never invent fake PNRs, prices, or links). Compare options in structured tables and emit a ```action JSON block with service ("train_booking" | "bus_booking" | "flight_booking" | "hotel_booking" | "travel_itinerary") for Human-in-the-Loop confirmation before opening external booking portals.',
  },
};

// Auto-detect which ensemble of agents should collaborate on a user request based on input intent
export function planAgentSwarmPipeline(
  userPrompt: string,
  explicitAgents?: AgentId[]
): AgentId[] {
  if (explicitAgents && explicitAgents.length > 0) {
    return explicitAgents;
  }

  const matched: AgentId[] = [];
  for (const agent of Object.values(LOT_DOMAIN_AGENTS)) {
    if (agent.domainKeywords.test(userPrompt)) {
      matched.push(agent.id);
    }
  }

  // Automatic Multi-Agent Collaboration Rules based on user intent:
  // 1. If user asks for a Full-Stack app / end-to-end, automatically pair Backend -> Frontend -> Fullstack
  if (
    matched.includes('fullstack_dev') ||
    (matched.includes('backend_dev') && matched.includes('frontend_dev'))
  ) {
    return ['backend_dev', 'frontend_dev', 'fullstack_dev'];
  }

  // 2. If user asks for Edge/Embedded AI + Hardware/ML, pair ML -> Embedded
  if (matched.includes('embedded_ai') && matched.includes('ml_engineer')) {
    return ['ml_engineer', 'embedded_ai'];
  }

  // 3. If user asks for VLSI + Embedded Firmware
  if (matched.includes('vlsi_architect') && matched.includes('embedded_ai')) {
    return ['vlsi_architect', 'embedded_ai'];
  }

  // 4. If user asks for Data Science + Analysis
  if (matched.includes('data_scientist') && matched.includes('data_analyst')) {
    return ['data_scientist', 'data_analyst'];
  }

  // 5. If user asks for Security Audit along with code building
  if (matched.includes('security_gatekeeper') && (matched.includes('backend_dev') || matched.includes('fullstack_dev'))) {
    return ['backend_dev', 'security_gatekeeper'];
  }

  if (matched.length === 0) {
    return ['lot_code_lead'];
  }

  // Cap automatic sequential swarm at 3 collaborating agents per turn for fast response
  return matched.slice(0, 3);
}

// Helper to detect primary intent domain agent
export function detectIntentDomainAgent(userPrompt: string): DomainAgentSpec {
  const pipeline = planAgentSwarmPipeline(userPrompt);
  const primaryId = pipeline[0] || 'lot_code_lead';
  return LOT_DOMAIN_AGENTS[primaryId] || LOT_DOMAIN_AGENTS.lot_code_lead;
}
