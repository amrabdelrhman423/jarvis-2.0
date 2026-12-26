/**
 * Mock telemetry and choreographed Jarvis 2.0 briefing sequence.
 * Mirrors the exact HUD figures and 5-step update flow from the Jarvis 2.0 demo.
 */

export const INITIAL_TELEMETRY = {
  revenue: {
    today: 482310,
    currency: '₹',
    deltaPct: 12,
    mrr: '₹18.4L',
    orders: 1142,
    avgTicket: '₹422',
    hourlyBars: [18, 24, 31, 28, 42, 55, 49, 63, 74, 81, 88, 96],
  },
  visitors: {
    online: 1284,
    peakCity: 'Mumbai',
    regions: [
      { name: 'Mumbai', pct: 46, count: 591 },
      { name: 'Bengaluru', pct: 19, count: 244 },
      { name: 'Delhi', pct: 14, count: 180 },
      { name: 'London', pct: 11, count: 141 },
      { name: 'New York', pct: 10, count: 128 },
    ],
  },
  services: [
    { name: 'api-gateway', latencyMs: 18, status: 'online', uptime: '99.98%' },
    { name: 'auth-core', latencyMs: 24, status: 'online', uptime: '99.99%' },
    { name: 'billing-sync', latencyMs: 38, status: 'online', uptime: '99.95%' },
    { name: 'edge-cdn', latencyMs: 14, status: 'online', uptime: '100.0%' },
    { name: 'realtime-ws', latencyMs: 42, status: 'online', uptime: '99.94%' },
    { name: 'deploy-worker', latencyMs: 49, status: 'online', uptime: '99.82%' },
  ],
  compute: {
    cpu: 34,
    mem: 61,
    gpu: 28,
    netMbps: 184,
    source: 'simulated',
    hostname: 'jarvis-node-01',
    uptimeSec: 384920,
    cpuHistory: [29, 32, 35, 31, 38, 42, 36, 33, 35, 39, 34, 34],
    memHistory: [57, 58, 59, 60, 59, 61, 62, 61, 60, 61, 61, 61],
    latencyMs: 42,
  },
  schedule: [
    { time: '10:00', title: 'Standup sync', status: 'DONE' },
    { time: '11:30', title: 'Design review', status: 'NOW' },
    { time: '14:00', title: 'Deploy pipeline audit', status: 'NEXT' },
    { time: '16:30', title: 'Investor update', status: 'LATER' },
  ],
  logs: [
    { time: '09:41:02', tag: 'CORE_INIT', message: 'Holographic projector online', level: 'ok' },
    { time: '09:41:08', tag: 'TELEMETRY', message: 'Telemetry stream synchronized', level: 'ok' },
    { time: '09:41:14', tag: 'NET_LINK', message: 'Edge mesh steady at 42 ms', level: 'ok' },
    { time: '09:41:19', tag: 'AUDIO_BUS', message: 'Web Speech & SFX channels armed', level: 'info' },
    { time: '09:41:24', tag: 'AI_BRAIN', message: 'Zero-billing engine standing by', level: 'ok' },
  ],
};

export const BRIEFING_STEPS = [
  {
    scene: 'orb',
    theme: 'normal',
    metric: 'ONLINE',
    sublabel: 'ALL SUBSYSTEMS READY',
    speech: 'Good morning, boss.',
    durationMs: 2200,
    logTag: 'BRIEFING',
    logMessage: 'Morning briefing initiated',
  },
  {
    scene: 'revenue',
    theme: 'normal',
    metric: '₹4,82,310',
    sublabel: '+12% SINCE MIDNIGHT',
    speech: 'Revenue is up 12 percent since midnight.',
    durationMs: 3400,
    logTag: 'REVENUE',
    logMessage: 'Revenue today ₹4,82,310 (+12%)',
  },
  {
    scene: 'globe',
    theme: 'normal',
    metric: '1,284',
    sublabel: 'VISITORS NOW · MUMBAI PEAK',
    speech: '1,284 people are online. Most of them are in Mumbai.',
    durationMs: 4000,
    logTag: 'VISITORS',
    logMessage: '1,284 live visitors · peak Mumbai (46%)',
  },
  {
    scene: 'servers',
    theme: 'normal',
    metric: '42 ms',
    sublabel: 'CLUSTER LATENCY · STEADY',
    speech: 'Servers are steady, at 42 milliseconds.',
    durationMs: 3200,
    logTag: 'SERVERS',
    logMessage: 'Cluster latency steady at 42 ms',
  },
  {
    scene: 'alert',
    theme: 'alert',
    metric: 'FAILED',
    sublabel: 'DEPLOY-WORKER · BUILD #842',
    speech: 'But one deploy failed overnight. Shall I roll it back?',
    durationMs: 4000,
    triggerAlert: true,
  },
];

export function formatINR(amount) {
  const value = Math.round(Number(amount) || 0);
  return '₹' + value.toLocaleString('en-IN');
}

export function cloneTelemetry(source = INITIAL_TELEMETRY) {
  return JSON.parse(JSON.stringify(source));
}
