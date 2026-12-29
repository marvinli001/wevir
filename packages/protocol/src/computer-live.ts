import { z } from 'zod';

export const COMPUTER_LIVE_PATH = '/computer-live/stream';
export const LiveModeSchema = z.enum(['guide', 'operate', 'preview']);
export const LiveProviderSchema = z.object({
  id: z.string().min(1).max(256),
  name: z.string(),
  model: z.string(),
  kind: z.enum(['openai', 'vision', 'qwen', 'gemini']),
});
export type LiveProvider = z.infer<typeof LiveProviderSchema>;
export const LiveOpenSchema = z.object({
  mode: LiveModeSchema,
  providerId: z.string().min(1).max(256).optional(),
  audio: z.boolean(),
  image: z.boolean(),
  labels: z.boolean(),
  calls: z.number().int().min(1).max(30),
});
export const LiveTicketSchema = z.object({
  runId: z.string().uuid(),
  ticket: z.string().length(64),
  version: z.literal(1),
});
export const LiveStatusSchema = z.object({
  enabled: z.boolean(),
  localSpeech: z.boolean(),
  providers: z.array(LiveProviderSchema),
});
const label = z.string().trim().min(1).max(160);
export const LiveStepSchema = z
  .strictObject({
    action: z.enum(['mark', 'wait', 'press', 'scroll', 'setValue', 'drag', 'ask', 'finish']),
    target: label,
    value: z.string().max(2000).optional(),
    after: label.optional(),
    expect: label.optional(),
  })
  .refine((step) =>
    step.action === 'scroll'
      ? ['up', 'down'].includes(step.value ?? '')
      : step.action === 'setValue' || step.action === 'drag'
        ? !!step.value
        : !step.value,
  );
export type LiveStep = z.infer<typeof LiveStepSchema>;
const epoch = z.number().int().positive();
const base = { epoch, seq: epoch };
export const LiveInputSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...base,
    type: z.literal('goal'),
    text: z.string().max(2000),
    labels: z.array(z.string().max(80)).max(32),
    image: z.boolean(),
  }),
  z.strictObject({ ...base, type: z.literal('interrupt') }),
  z.strictObject({
    ...base,
    type: z.literal('receipt'),
    status: z.enum(['verified', 'marked', 'unknown', 'cancelled', 'rejected', 'preview']),
    id: epoch,
  }),
]);
export const LiveOutputSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('proposal'), step: LiveStepSchema, id: epoch }),
  z.strictObject({ ...base, type: z.literal('caption'), text: z.string().max(2000) }),
  z.strictObject({
    ...base,
    type: z.literal('usage'),
    bytes: z.number(),
    calls: z.number(),
    audioMs: z.number(),
    images: z.number(),
    tokens: z.number().nullable(),
  }),
  z.strictObject({ ...base, type: z.literal('error') }),
]);
export type LiveInput = z.infer<typeof LiveInputSchema>;
export type LiveOutput = z.infer<typeof LiveOutputSchema>;
export const LIVE_IMAGE_LIMIT = 2097152;
export function livePacket(kind: 1 | 2, epoch: number, seq: number, data: Uint8Array) {
  if (!data.byteLength || data.byteLength > (kind === 1 ? 64000 : LIVE_IMAGE_LIMIT))
    throw Error('Invalid payload');
  const packet = new Uint8Array(10 + data.byteLength);
  const view = new DataView(packet.buffer);
  packet[0] = 1;
  packet[1] = kind;
  view.setUint32(2, epoch);
  view.setUint32(6, seq);
  packet.set(data, 10);
  return packet;
}
