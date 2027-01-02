import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import frozen010 from './compat/0.1.0.json' with { type: 'json' };
import frozen020 from './compat/0.2.0.json' with { type: 'json' };
import frozen030 from './compat/0.3.0.json' with { type: 'json' };
import frozen040 from './compat/0.4.0.json' with { type: 'json' };
import frozen050 from './compat/0.5.0.json' with { type: 'json' };
import frozen060 from './compat/0.6.0.json' with { type: 'json' };
import frozen070 from './compat/0.7.0.json' with { type: 'json' };
import frozen080 from './compat/0.8.0.json' with { type: 'json' };
import frozen090 from './compat/0.9.0.json' with { type: 'json' };
import frozen0100 from './compat/0.10.0.json' with { type: 'json' };
import frozen0110 from './compat/0.11.0.json' with { type: 'json' };
import frozen0120 from './compat/0.12.0.json' with { type: 'json' };
import frozen0130 from './compat/0.13.0.json' with { type: 'json' };
import frozen0140 from './compat/0.14.0.json' with { type: 'json' };
import frozen0150 from './compat/0.15.0.json' with { type: 'json' };
import frozen0160 from './compat/0.16.0.json' with { type: 'json' };
import frozen0170 from './compat/0.17.0.json' with { type: 'json' };
import frozen0180 from './compat/0.18.0.json' with { type: 'json' };
import frozen0190 from './compat/0.19.0.json' with { type: 'json' };
import frozen0200 from './compat/0.20.0.json' with { type: 'json' };
import frozen0210 from './compat/0.21.0.json' with { type: 'json' };
import frozen0220 from './compat/0.22.0.json' with { type: 'json' };
import frozen0230 from './compat/0.23.0.json' with { type: 'json' };
import frozen0240 from './compat/0.24.0.json' with { type: 'json' };
import frozen0250 from './compat/0.25.0.json' with { type: 'json' };
import frozen0260 from './compat/0.26.0.json' with { type: 'json' };
import frozen0270 from './compat/0.27.0.json' with { type: 'json' };
import frozen0280 from './compat/0.28.0.json' with { type: 'json' };
import frozen0290 from './compat/0.29.0.json' with { type: 'json' };
import frozen0300 from './compat/0.30.0.json' with { type: 'json' };
import frozen0310 from './compat/0.31.0.json' with { type: 'json' };
import frozen0320 from './compat/0.32.0.json' with { type: 'json' };
import frozen0330 from './compat/0.33.0.json' with { type: 'json' };
import frozen0340 from './compat/0.34.0.json' with { type: 'json' };
import frozen0350 from './compat/0.35.0.json' with { type: 'json' };
import frozen0360 from './compat/0.36.0.json' with { type: 'json' };
import frozen0370 from './compat/0.37.0.json' with { type: 'json' };
import frozen0380 from './compat/0.38.0.json' with { type: 'json' };
import frozen0390 from './compat/0.39.0.json' with { type: 'json' };
import frozen0400 from './compat/0.40.0.json' with { type: 'json' };
import frozen0410 from './compat/0.41.0.json' with { type: 'json' };
import frozen0420 from './compat/0.42.0.json' with { type: 'json' };
import frozen0430 from './compat/0.43.0.json' with { type: 'json' };
import frozen0440 from './compat/0.44.0.json' with { type: 'json' };
import frozen0450 from './compat/0.45.0.json' with { type: 'json' };
import frozen0460 from './compat/0.46.0.json' with { type: 'json' };
import frozen0470 from './compat/0.47.0.json' with { type: 'json' };
import frozen0480 from './compat/0.48.0.json' with { type: 'json' };
import frozen0490 from './compat/0.49.0.json' with { type: 'json' };
import frozen0500 from './compat/0.50.0.json' with { type: 'json' };
import frozen0510 from './compat/0.51.0.json' with { type: 'json' };
import frozen0520 from './compat/0.52.0.json' with { type: 'json' };
import frozen0530 from './compat/0.53.0.json' with { type: 'json' };
import frozen0540 from './compat/0.54.0.json' with { type: 'json' };
import frozen0550 from './compat/0.55.0.json' with { type: 'json' };
import frozen0560 from './compat/0.56.0.json' with { type: 'json' };
import frozen0570 from './compat/0.57.0.json' with { type: 'json' };
import frozen0580 from './compat/0.58.0.json' with { type: 'json' };
import frozen0590 from './compat/0.59.0.json' with { type: 'json' };
import frozen0600 from './compat/0.60.0.json' with { type: 'json' };
import frozen0610 from './compat/0.61.0.json' with { type: 'json' };
import frozen0620 from './compat/0.62.0.json' with { type: 'json' };
import frozen0630 from './compat/0.63.0.json' with { type: 'json' };
import frozen0640 from './compat/0.64.0.json' with { type: 'json' };
import frozen0650 from './compat/0.65.0.json' with { type: 'json' };
import frozen0660 from './compat/0.66.0.json' with { type: 'json' };
import frozen0670 from './compat/0.67.0.json' with { type: 'json' };
import frozen0680 from './compat/0.68.0.json' with { type: 'json' };
import frozen0690 from './compat/0.69.0.json' with { type: 'json' };
import frozen0700 from './compat/0.70.0.json' with { type: 'json' };
import frozen0710 from './compat/0.71.0.json' with { type: 'json' };
import frozen0720 from './compat/0.72.0.json' with { type: 'json' };
import frozen0730 from './compat/0.73.0.json' with { type: 'json' };
import frozen0740 from './compat/0.74.0.json' with { type: 'json' };
import frozen0750 from './compat/0.75.0.json' with { type: 'json' };
import frozen0760 from './compat/0.76.0.json' with { type: 'json' };
import frozen0770 from './compat/0.77.0.json' with { type: 'json' };
import frozen0780 from './compat/0.78.0.json' with { type: 'json' };
import frozen0790 from './compat/0.79.0.json' with { type: 'json' };
import frozen0800 from './compat/0.80.0.json' with { type: 'json' };
import frozen0810 from './compat/0.81.0.json' with { type: 'json' };
import frozen0820 from './compat/0.82.0.json' with { type: 'json' };
import frozen0830 from './compat/0.83.0.json' with { type: 'json' };
import frozen0840 from './compat/0.84.0.json' with { type: 'json' };
import frozen0850 from './compat/0.85.0.json' with { type: 'json' };
import frozen0860 from './compat/0.86.0.json' with { type: 'json' };
import frozen0870 from './compat/0.87.0.json' with { type: 'json' };
import frozen0880 from './compat/0.88.0.json' with { type: 'json' };
import frozen0890 from './compat/0.89.0.json' with { type: 'json' };
import frozen0900 from './compat/0.90.0.json' with { type: 'json' };
import frozen0910 from './compat/0.91.0.json' with { type: 'json' };
import frozen0920 from './compat/0.92.0.json' with { type: 'json' };
import frozen0930 from './compat/0.93.0.json' with { type: 'json' };
import frozen0940 from './compat/0.94.0.json' with { type: 'json' };
import frozen0950 from './compat/0.95.0.json' with { type: 'json' };
import frozen0960 from './compat/0.96.0.json' with { type: 'json' };
import frozen0970 from './compat/0.97.0.json' with { type: 'json' };
import frozen0980 from './compat/0.98.0.json' with { type: 'json' };
import frozen0990 from './compat/0.99.0.json' with { type: 'json' };
import frozen01010 from './compat/0.101.0.json' with { type: 'json' };
import frozen01020 from './compat/0.102.0.json' with { type: 'json' };
import frozen01040 from './compat/0.104.0.json' with { type: 'json' };
import frozen01050 from './compat/0.105.0.json' with { type: 'json' };
import frozen01060 from './compat/0.106.0.json' with { type: 'json' };
import frozen01070 from './compat/0.107.0.json' with { type: 'json' };
import frozen01080 from './compat/0.108.0.json' with { type: 'json' };
import frozen01090 from './compat/0.109.0.json' with { type: 'json' };
import frozen01100 from './compat/0.110.0.json' with { type: 'json' };
import frozen01110 from './compat/0.111.0.json' with { type: 'json' };
import frozen01120 from './compat/0.112.0.json' with { type: 'json' };
import frozen01130 from './compat/0.113.0.json' with { type: 'json' };
import frozen01140 from './compat/0.114.0.json' with { type: 'json' };
import frozen01170 from './compat/0.117.0.json' with { type: 'json' };
import frozen01180 from './compat/0.118.0.json' with { type: 'json' };
import frozen01190 from './compat/0.119.0.json' with { type: 'json' };
import frozen01200 from './compat/0.120.0.json' with { type: 'json' };
import frozen01210 from './compat/0.121.0.json' with { type: 'json' };
import frozen01220 from './compat/0.122.0.json' with { type: 'json' };
import frozen01230 from './compat/0.123.0.json' with { type: 'json' };
import frozen01240 from './compat/0.124.0.json' with { type: 'json' };
import frozen01250 from './compat/0.125.0.json' with { type: 'json' };
import frozen01260 from './compat/0.126.0.json' with { type: 'json' };
import frozen01270 from './compat/0.127.0.json' with { type: 'json' };
import frozen01280 from './compat/0.128.0.json' with { type: 'json' };
import frozen01290 from './compat/0.129.0.json' with { type: 'json' };
import frozen01300 from './compat/0.130.0.json' with { type: 'json' };
import frozen01310 from './compat/0.131.0.json' with { type: 'json' };
import frozen01320 from './compat/0.132.0.json' with { type: 'json' };
import frozen01330 from './compat/0.133.0.json' with { type: 'json' };
import frozen01340 from './compat/0.134.0.json' with { type: 'json' };
import frozen01350 from './compat/0.135.0.json' with { type: 'json' };
import frozen01360 from './compat/0.136.0.json' with { type: 'json' };
import frozen01370 from './compat/0.137.0.json' with { type: 'json' };
import frozen01380 from './compat/0.138.0.json' with { type: 'json' };
import frozen01390 from './compat/0.139.0.json' with { type: 'json' };
import frozen01400 from './compat/0.140.0.json' with { type: 'json' };
import frozen01410 from './compat/0.141.0.json' with { type: 'json' };
import frozen01420 from './compat/0.142.0.json' with { type: 'json' };
import frozen01430 from './compat/0.143.0.json' with { type: 'json' };
import frozen01440 from './compat/0.144.0.json' with { type: 'json' };
import frozen01450 from './compat/0.145.0.json' with { type: 'json' };
import frozen01460 from './compat/0.146.0.json' with { type: 'json' };
import frozen01470 from './compat/0.147.0.json' with { type: 'json' };
import frozen01480 from './compat/0.148.0.json' with { type: 'json' };
import frozen01490 from './compat/0.149.0.json' with { type: 'json' };
import frozen01500 from './compat/0.150.0.json' with { type: 'json' };
import frozen01510 from './compat/0.151.0.json' with { type: 'json' };
import frozen01520 from './compat/0.152.0.json' with { type: 'json' };
import frozen01530 from './compat/0.153.0.json' with { type: 'json' };
import frozen01540 from './compat/0.154.0.json' with { type: 'json' };
import frozen01550 from './compat/0.155.0.json' with { type: 'json' };
import frozen01560 from './compat/0.156.0.json' with { type: 'json' };
import frozen01570 from './compat/0.157.0.json' with { type: 'json' };
import frozen01580 from './compat/0.158.0.json' with { type: 'json' };
import frozen01590 from './compat/0.159.0.json' with { type: 'json' };
import frozen01600 from './compat/0.160.0.json' with { type: 'json' };
import frozen01610 from './compat/0.161.0.json' with { type: 'json' };
import frozen01620 from './compat/0.162.0.json' with { type: 'json' };
import frozen01630 from './compat/0.163.0.json' with { type: 'json' };
import frozen01640 from './compat/0.164.0.json' with { type: 'json' };
import frozen01650 from './compat/0.165.0.json' with { type: 'json' };
import frozen01660 from './compat/0.166.0.json' with { type: 'json' };
import frozen01670 from './compat/0.167.0.json' with { type: 'json' };
import frozen01680 from './compat/0.168.0.json' with { type: 'json' };
import frozen01690 from './compat/0.169.0.json' with { type: 'json' };
import frozen01700 from './compat/0.170.0.json' with { type: 'json' };
import frozen01710 from './compat/0.171.0.json' with { type: 'json' };
import frozen01720 from './compat/0.172.0.json' with { type: 'json' };
import frozen01730 from './compat/0.173.0.json' with { type: 'json' };
import frozen01740 from './compat/0.174.0.json' with { type: 'json' };
import frozen01750 from './compat/0.175.0.json' with { type: 'json' };
import frozen01760 from './compat/0.176.0.json' with { type: 'json' };
import frozen01770 from './compat/0.177.0.json' with { type: 'json' };
import frozen01780 from './compat/0.178.0.json' with { type: 'json' };
import frozen01790 from './compat/0.179.0.json' with { type: 'json' };
import frozen01800 from './compat/0.180.0.json' with { type: 'json' };
import frozen01810 from './compat/0.181.0.json' with { type: 'json' };
import frozen01830 from './compat/0.183.0.json' with { type: 'json' };
import frozen01840 from './compat/0.184.0.json' with { type: 'json' };
import frozen01850 from './compat/0.185.0.json' with { type: 'json' };
import frozen01860 from './compat/0.186.0.json' with { type: 'json' };
import frozen01870 from './compat/0.187.0.json' with { type: 'json' };
import frozen01880 from './compat/0.188.0.json' with { type: 'json' };
import frozen01890 from './compat/0.189.0.json' with { type: 'json' };
import frozen01891 from './compat/0.189.1.json' with { type: 'json' };
import frozen01900 from './compat/0.190.0.json' with { type: 'json' };
import frozen01910 from './compat/0.191.0.json' with { type: 'json' };
import frozen01920 from './compat/0.192.0.json' with { type: 'json' };
import frozen01930 from './compat/0.193.0.json' with { type: 'json' };
import frozen01940 from './compat/0.194.0.json' with { type: 'json' };
import frozen01950 from './compat/0.195.0.json' with { type: 'json' };
import frozen01960 from './compat/0.196.0.json' with { type: 'json' };
import frozen01970 from './compat/0.197.0.json' with { type: 'json' };
import frozen01980 from './compat/0.198.0.json' with { type: 'json' };
import frozen01990 from './compat/0.199.0.json' with { type: 'json' };
import frozen02000 from './compat/0.200.0.json' with { type: 'json' };
import frozen02010 from './compat/0.201.0.json' with { type: 'json' };
import frozen02020 from './compat/0.202.0.json' with { type: 'json' };
import frozen02030 from './compat/0.203.0.json' with { type: 'json' };
import frozen02040 from './compat/0.204.0.json' with { type: 'json' };
import frozen02050 from './compat/0.205.0.json' with { type: 'json' };
import frozen02060 from './compat/0.206.0.json' with { type: 'json' };
import frozen02070 from './compat/0.207.0.json' with { type: 'json' };
import frozen02080 from './compat/0.208.0.json' with { type: 'json' };
import frozen02090 from './compat/0.209.0.json' with { type: 'json' };
import {
  ErrorCode,
  type ErrorCodeName,
  ErrorDataSchemas,
  EventPayloadSchemas,
  isKnownEventType,
  isMethodName,
  JsonRpcErrorResponseSchema,
  MethodSchemas,
  NotificationSchemas,
  WevirEventSchema,
} from './index.js';

// compat/<版本>.json 是该协议版本发布时冻结的报文样本，之后只加新文件、不改旧文件。
// 当前 schema 必须仍能解析所有旧样本（host-api.md「兼容规则」）。

interface FrozenSamples {
  protocolVersion: string;
  methods: Record<string, { params: unknown[]; result: unknown[] }>;
  notifications: Record<string, unknown[]>;
  events: unknown[];
  errors: { name: string; response: { error: { code: number; data?: unknown } } }[];
}

const frozenVersions: FrozenSamples[] = [
  frozen010,
  frozen020,
  frozen030,
  frozen040,
  frozen050,
  frozen060,
  frozen070,
  frozen080,
  frozen090,
  frozen0100,
  frozen0110,
  frozen0120,
  frozen0130,
  frozen0140,
  frozen0150,
  frozen0160,
  frozen0170,
  frozen0180,
  frozen0190,
  frozen0200,
  frozen0210,
  frozen0220,
  frozen0230,
  frozen0240,
  frozen0250,
  frozen0260,
  frozen0270,
  frozen0280,
  frozen0290,
  frozen0300,
  frozen0310,
  frozen0320,
  frozen0330,
  frozen0340,
  frozen0350,
  frozen0360,
  frozen0370,
  frozen0380,
  frozen0390,
  frozen0400,
  frozen0410,
  frozen0420,
  frozen0430,
  frozen0440,
  frozen0450,
  frozen0460,
  frozen0470,
  frozen0480,
  frozen0490,
  frozen0500,
  frozen0510,
  frozen0520,
  frozen0530,
  frozen0540,
  frozen0550,
  frozen0560,
  frozen0570,
  frozen0580,
  frozen0590,
  frozen0600,
  frozen0610,
  frozen0620,
  frozen0630,
  frozen0640,
  frozen0650,
  frozen0660,
  frozen0670,
  frozen0680,
  frozen0690,
  frozen0700,
  frozen0710,
  frozen0720,
  frozen0730,
  frozen0740,
  frozen0750,
  frozen0760,
  frozen0770,
  frozen0780,
  frozen0790,
  frozen0800,
  frozen0810,
  frozen0820,
  frozen0830,
  frozen0840,
  frozen0850,
  frozen0860,
  frozen0870,
  frozen0880,
  frozen0890,
  frozen0900,
  frozen0910,
  frozen0920,
  frozen0930,
  frozen0940,
  frozen0950,
  frozen0960,
  frozen0970,
  frozen0980,
  frozen0990,
  frozen01010,
  frozen01020,
  frozen01040,
  frozen01050,
  frozen01060,
  frozen01070,
  frozen01080,
  frozen01090,
  frozen01100,
  frozen01110,
  frozen01120,
  frozen01130,
  frozen01140,
  frozen01170,
  frozen01180,
  frozen01190,
  frozen01200,
  frozen01210,
  frozen01220,
  frozen01230,
  frozen01240,
  frozen01250,
  frozen01260,
  frozen01270,
  frozen01280,
  frozen01290,
  frozen01300,
  frozen01310,
  frozen01320,
  frozen01330,
  frozen01340,
  frozen01350,
  frozen01360,
  frozen01370,
  frozen01380,
  frozen01390,
  frozen01400,
  frozen01410,
  frozen01420,
  frozen01430,
  frozen01440,
  frozen01450,
  frozen01460,
  frozen01470,
  frozen01480,
  frozen01490,
  frozen01500,
  frozen01510,
  frozen01520,
  frozen01530,
  frozen01540,
  frozen01550,
  frozen01560,
  frozen01570,
  frozen01580,
  frozen01590,
  frozen01600,
  frozen01610,
  frozen01620,
  frozen01630,
  frozen01640,
  frozen01650,
  frozen01660,
  frozen01670,
  frozen01680,
  frozen01690,
  frozen01700,
  frozen01710,
  frozen01720,
  frozen01730,
  frozen01740,
  frozen01750,
  frozen01760,
  frozen01770,
  frozen01780,
  frozen01790,
  frozen01800,
  frozen01850,
  frozen01860,
  frozen01870,
  frozen01880,
  frozen01890,
  frozen01891,
  frozen01900,
  frozen01910,
  frozen01920,
  frozen01930,
  frozen01940,
  frozen01950,
  frozen01960,
  frozen01970,
  frozen01980,
  frozen01990,
  frozen02000,
  frozen02010,
  frozen02020,
  frozen02030,
  frozen02040,
  frozen02050,
  frozen02060,
  frozen02070,
  frozen02080,
  frozen02090,
  frozen01830,
  frozen01810,
  frozen01840,
];

function issuesOf(schema: z.ZodType, value: unknown) {
  return schema.safeParse(value).error?.issues;
}

describe.each(frozenVersions)('旧报文仍能解析：$protocolVersion', (frozen) => {
  it('方法：名字都还在，params 与 result 都能解析', () => {
    for (const [method, samples] of Object.entries(frozen.methods)) {
      expect(isMethodName(method), `方法被删除：${method}`).toBe(true);
      if (!isMethodName(method)) continue;
      for (const params of samples.params) {
        expect(issuesOf(MethodSchemas[method].params, params), method).toBeUndefined();
      }
      for (const result of samples.result) {
        expect(issuesOf(MethodSchemas[method].result, result), method).toBeUndefined();
      }
    }
  });

  it('通知', () => {
    for (const [name, samples] of Object.entries(frozen.notifications)) {
      expect(name in NotificationSchemas, `通知被删除：${name}`).toBe(true);
      const schema = NotificationSchemas[name as keyof typeof NotificationSchemas].params;
      for (const params of samples) expect(issuesOf(schema, params), name).toBeUndefined();
    }
  });

  it('事件：类型都还在，整条事件能解析', () => {
    for (const event of frozen.events) {
      const type = (event as { type: string }).type;
      expect(isKnownEventType(type), `事件类型被删除：${type}`).toBe(true);
      expect(issuesOf(WevirEventSchema, event), type).toBeUndefined();
    }
  });

  it('错误：数值没变，data 能解析', () => {
    for (const { name, response } of frozen.errors) {
      expect(ErrorCode[name as ErrorCodeName], `错误码被删除或改值：${name}`).toBe(
        response.error.code,
      );
      expect(issuesOf(JsonRpcErrorResponseSchema, response), name).toBeUndefined();
      const dataSchema = ErrorDataSchemas[name as keyof typeof ErrorDataSchemas];
      expect(issuesOf(dataSchema, response.error.data), name).toBeUndefined();
    }
  });
});

describe('兼容纪律的演示', () => {
  const objectSchemas: [string, z.ZodObject][] = [
    ...Object.entries(MethodSchemas).flatMap(([m, s]) =>
      [
        [`${m} params`, s.params],
        [`${m} result`, s.result],
      ].filter((entry): entry is [string, z.ZodObject] => entry[1] instanceof z.ZodObject),
    ),
    ...Object.entries(EventPayloadSchemas),
  ];

  /** 最早冻结了这个形状的版本里的样本（后来新增的事件类型只出现在新版本的样本里）。 */
  function frozenSamplesFor(name: string): unknown[] {
    const [key, part] = name.split(' ');
    for (const frozen of frozenVersions) {
      const method = frozen.methods[key as string];
      if (method && (part === 'params' || part === 'result')) return method[part];
      const payloads = frozen.events
        .filter((event) => (event as { type: string }).type === name)
        .map((event) => (event as { payload: unknown }).payload);
      if (payloads.length > 0) return payloads;
    }
    return [];
  }

  it('给 schema 加一个 optional 字段后，旧样本照样通过（新 Host 读旧客户端）', () => {
    for (const [name, schema] of objectSchemas) {
      const evolved = schema.extend({ addedInFuture: z.string().optional() });
      const samples = frozenSamplesFor(name);
      expect(samples.length, `没有冻结样本：${name}`).toBeGreaterThan(0);
      for (const sample of samples) expect(issuesOf(evolved, sample), name).toBeUndefined();
    }
  });

  it('新报文多出的字段，旧 schema 忽略它（旧客户端读新 Host）', () => {
    for (const [name, schema] of objectSchemas) {
      for (const sample of frozenSamplesFor(name)) {
        const newer = { ...(sample as object), addedInFuture: 'x' };
        const parsed = schema.safeParse(newer);
        expect(parsed.error?.issues, name).toBeUndefined();
        expect(parsed.data).not.toHaveProperty('addedInFuture');
      }
    }
  });
});
