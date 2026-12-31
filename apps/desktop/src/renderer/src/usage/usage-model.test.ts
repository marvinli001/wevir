import type { ProviderProfile, UsageTiming } from '@wevir/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCALES } from '@/i18n/locales';
import {
  aggregateCost,
  aggregateRequests,
  approxNote,
  averageFirstToken,
  bucketEdges,
  bucketLabel,
  bucketTitle,
  cacheHitRate,
  calendarDays,
  createThrottle,
  customRangeLabel,
  filterProviders,
  formatAxis,
  formatCost,
  formatCostAxis,
  formatInteger,
  formatPercent,
  formatSeconds,
  formatSpeed,
  formatTokensApprox,
  formatTokensFit,
  labelStride,
  localMidnight,
  niceTicks,
  pageCount,
  parseTimeInput,
  pickDay,
  providerLogoOf,
  providerTitle,
  recordTime,
  selectModel,
  selectProvider,
  sourceDisplay,
  spanEdges,
  speedOf,
  timingSpeed,
  toFilter,
  totalTokens,
  usageAvailability,
  usagePeriod,
} from './usage-model';

/** Intl 在数字与单位之间用不换行空格（U+00A0 / U+202F），比较时都当普通空格。 */
const plain = (text: string | undefined) => text?.replace(/\s/g, ' ');

const tokens = { input: 100, output: 50, cacheRead: 300, cacheWrite: 100, reasoning: 20 };

describe('功能门控', () => {
  it('精度筛选与服务商、模型组合', () => {
    expect(toFilter({ precision: 'exact', providerId: 'p', model: 'm' })).toEqual({
      precision: 'exact',
      providerIds: ['p'],
      models: ['m'],
    });
  });

  it('没连上是 pending，Host 声明 usage_stats 才可用', () => {
    expect(usageAvailability(undefined)).toBe('pending');
    expect(usageAvailability({})).toBe('unsupported');
    expect(usageAvailability({ usage_stats: false })).toBe('unsupported');
    expect(usageAvailability({ usage_stats: true })).toBe('ready');
  });
});

describe('分桶边界', () => {
  let tz: string | undefined;
  beforeEach(() => {
    tz = process.env.TZ;
  });
  afterEach(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it('今天：本地零点到下一个零点，每小时一桶', () => {
    process.env.TZ = 'Asia/Shanghai';
    const now = new Date(2026, 9, 20, 15, 42);
    const edges = bucketEdges('today', now);
    expect(edges).toHaveLength(25);
    expect(edges[0]).toBe(new Date(2026, 9, 20).getTime());
    expect(edges.at(-1)).toBe(new Date(2026, 9, 21).getTime());
    expect(edges[1]).toBe(new Date(2026, 9, 20, 1).getTime());
  });

  it('近 N 天：到今天为止的 N 天，边界是各天的本地零点', () => {
    process.env.TZ = 'Asia/Shanghai';
    const now = new Date(2026, 9, 20, 9);
    const week = bucketEdges('7d', now);
    expect(week).toHaveLength(8);
    expect(week[0]).toBe(new Date(2026, 9, 14).getTime());
    expect(week.at(-1)).toBe(new Date(2026, 9, 21).getTime());
    expect(bucketEdges('30d', now)).toHaveLength(31);
    expect(bucketEdges('90d', now)).toHaveLength(91);
  });

  it('跨夏令时：天的边界仍是零点，那天的小时桶是 23 或 25 个，全部严格升序', () => {
    process.env.TZ = 'America/New_York';
    // 2026-03-08 春季拨快、2026-11-01 秋季拨慢。
    const spring = bucketEdges('today', new Date(2026, 2, 8, 12));
    const fall = bucketEdges('today', new Date(2026, 10, 1, 12));
    expect(spring).toHaveLength(24);
    expect(fall).toHaveLength(26);
    const days = bucketEdges('7d', new Date(2026, 2, 10, 12));
    for (const edge of days) {
      const at = new Date(edge);
      expect([at.getHours(), at.getMinutes()]).toEqual([0, 0]);
    }
    expect((days[5] ?? 0) - (days[4] ?? 0)).toBe(23 * 3_600_000);
    for (const edges of [spring, fall, days]) {
      for (let index = 1; index < edges.length; index++) {
        expect(edges[index] ?? 0).toBeGreaterThan(edges[index - 1] ?? 0);
      }
    }
    expect(localMidnight(new Date(2026, 10, 1, 23), 1)).toBe(new Date(2026, 10, 2).getTime());
  });

  it('自定义：首尾是起止本身，中间按整点切；两天以内按小时，再长按天、按月、按年', () => {
    process.env.TZ = 'Asia/Shanghai';
    const now = new Date(2026, 10, 8, 22, 31);
    const from = new Date(2026, 10, 7, 9, 30).getTime();
    const hourly = usagePeriod({ from, to: new Date(2026, 10, 8, 12, 15).getTime() }, now);
    expect(hourly.unit).toBe('hour');
    expect(hourly.spansDays).toBe(true);
    expect(hourly.edges[0]).toBe(from);
    expect(hourly.edges[1]).toBe(new Date(2026, 10, 7, 10).getTime());
    expect(hourly.edges.at(-1)).toBe(new Date(2026, 10, 8, 12, 15).getTime());
    expect(hourly.edges).toHaveLength(29);

    const sameDay = usagePeriod({ from, to: new Date(2026, 10, 7, 18).getTime() }, now);
    expect([sameDay.unit, sameDay.spansDays, sameDay.today]).toEqual(['hour', false, false]);

    const live = usagePeriod({ from: new Date(2026, 9, 9, 22, 31).getTime() }, now);
    expect(live.unit).toBe('day');
    expect(live.edges.at(-1)).toBe(now.getTime());
    expect(live.edges[1]).toBe(new Date(2026, 9, 10).getTime());
    expect(live.edges).toHaveLength(32);

    const year = usagePeriod({ from: new Date(2025, 10, 8).getTime() }, now);
    expect(year.unit).toBe('month');
    expect(year.edges[1]).toBe(new Date(2025, 11, 1).getTime());
    const decades = usagePeriod({ from: new Date(2001, 0, 1).getTime() }, now);
    expect(decades.unit).toBe('year');
    expect(decades.edges.length - 1).toBeLessThanOrEqual(400);

    // 结束不晚于开始：取开始之后一分钟，边界仍是升序。
    expect(usagePeriod({ from, to: from }, now).edges).toEqual([from, from + 60_000]);
    expect(spanEdges(from, from + 10 * 60_000, 'hour')).toEqual([from, from + 10 * 60_000]);
    expect(usagePeriod('today', now)).toMatchObject({ unit: 'hour', today: true });
  });
});

describe('自定义时间段的选择', () => {
  const at = (...parts: [number, number, number, number?, number?]) => new Date(...parts).getTime();

  it('先改开始再改结束，时分不变；结束早于开始时那天成为新的开始', () => {
    const draft = {
      from: at(2026, 9, 9, 22, 31),
      to: at(2026, 10, 8, 22, 31),
      live: false,
      field: 'from' as const,
    };
    const started = pickDay(draft, new Date(2026, 9, 12));
    expect(started).toMatchObject({ from: at(2026, 9, 12, 22, 31), field: 'to' });
    const ended = pickDay(started, new Date(2026, 9, 20));
    expect(ended).toMatchObject({ from: at(2026, 9, 12, 22, 31), to: at(2026, 9, 20, 22, 31) });
    const earlier = pickDay(ended, new Date(2026, 9, 1));
    expect(earlier).toMatchObject({ from: at(2026, 9, 1, 22, 31), to: at(2026, 9, 20, 22, 31) });
    // 开始挪到结束之后：结束跟着挪到同一天。
    const later = pickDay({ ...draft, to: at(2026, 9, 10, 8) }, new Date(2026, 9, 15));
    expect(later).toMatchObject({ from: at(2026, 9, 15, 22, 31), to: at(2026, 9, 15, 22, 31) });
    // 结束跟随当前时刻：日历只改开始。
    expect(pickDay({ ...draft, live: true, field: 'to' }, new Date(2026, 9, 3))).toMatchObject({
      from: at(2026, 9, 3, 22, 31),
      to: draft.to,
      field: 'from',
    });
  });

  it('时间框的值', () => {
    const base = at(2026, 9, 9, 22, 31);
    expect(parseTimeInput(base, '07:05')).toBe(at(2026, 9, 9, 7, 5));
    expect(parseTimeInput(base, '7:05')).toBe(at(2026, 9, 9, 7, 5));
    expect(parseTimeInput(base, '24:00')).toBeUndefined();
    expect(parseTimeInput(base, '7:')).toBeUndefined();
  });

  it('月历 6 行，从这月 1 日所在的一周开始', () => {
    const sunday = calendarDays(new Date(2026, 9, 1), 0);
    expect(sunday).toHaveLength(42);
    expect(sunday[0]?.getTime()).toBe(at(2026, 8, 27));
    const monday = calendarDays(new Date(2026, 9, 1), 1);
    expect(monday[0]?.getTime()).toBe(at(2026, 8, 28));
    expect(calendarDays(new Date(2026, 1, 1), 0)[0]?.getTime()).toBe(at(2026, 1, 1));
  });
});

describe('筛选', () => {
  it('ZUV API、Codex 与全部来源默认都查询全部精度', () => {
    expect(toFilter(selectProvider('zuv-api-login'))).toEqual({ providerIds: ['zuv-api-login'] });
    expect(toFilter(selectProvider('chatgpt'))).toEqual({ providerIds: ['chatgpt'] });
    expect(toFilter(selectProvider(undefined))).toBeUndefined();
  });

  it('清掉模型时保留来源', () => {
    const full = { providerId: 'p1', model: 'm' } as const;
    expect(selectModel(full, undefined)).toEqual({ providerId: 'p1' });
    expect(selectModel({}, 'x')).toEqual({ model: 'x' });
  });

  it('转成 Host 的筛选，什么都没选时省略', () => {
    expect(toFilter({})).toBeUndefined();
    expect(toFilter({ providerId: 'p1', model: 'm' })).toEqual({
      providerIds: ['p1'],
      models: ['m'],
    });
    expect(pageCount(0)).toBe(1);
    expect(pageCount(50)).toBe(1);
    expect(pageCount(51)).toBe(2);
  });
});

describe('token 与速度', () => {
  it('总量是四项之和，命中率按输入侧算', () => {
    expect(totalTokens(tokens)).toBe(550);
    expect(cacheHitRate(tokens)).toBeCloseTo(0.6);
    expect(cacheHitRate({ ...tokens, input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
  });

  it('耗时不到 1 秒或输出不到 200 token 不算速度', () => {
    expect(speedOf(1000, 10_000)).toBe(100);
    expect(speedOf(1000, 999)).toBeUndefined();
    expect(speedOf(199, 10_000)).toBeUndefined();
    expect(speedOf(1000, undefined)).toBeUndefined();
    const timing: UsageTiming = {
      timedRequests: 3,
      outputTokens: 3000,
      durationMs: 60_000,
      firstTokenCount: 2,
      firstTokenMs: 3000,
    };
    expect(timingSpeed(timing)).toBe(50);
    expect(averageFirstToken(timing)).toBe(1500);
    expect(averageFirstToken({ ...timing, firstTokenCount: 0, firstTokenMs: 0 })).toBeUndefined();
  });
});

describe('数字的写法', () => {
  // 每种界面语言的约数（Intl 的紧凑写法），中日韩用万 / 亿（萬 / 億、만 / 억）。
  const APPROX: Record<string, [string, string, string]> = {
    en: ['12.35K', '228M', '32.5B'],
    'zh-CN': ['1.23万', '2.28亿', '325亿'],
    'zh-TW': ['1.23萬', '2.28億', '325億'],
    fr: ['12,35 k', '228 M', '32,5 Md'],
    de: ['12.345', '228 Mio.', '32,5 Mrd.'],
    it: ['12,35K', '228 Mln', '32,5 Mld'],
    es: ['12,35 mil', '228 M', '32,5 mil M'],
    ja: ['1.23万', '2.28億', '325億'],
    ko: ['1.23만', '2.28억', '325억'],
    ru: ['12,35 тыс.', '228 млн', '32,5 млрд'],
  };
  // CLDR 48 才给意大利语加上千的紧凑写法；更早的 ICU 和德语一样写完整数字。
  const APPROX_BEFORE_CLDR_48: Record<string, [string, string, string]> = {
    it: ['12.345', '228 Mln', '32,5 Mld'],
  };
  const cldrMajor = Number(process.versions.cldr?.split('.')[0] ?? 0);

  it('十种界面语言的约数都核对过', () => {
    expect(Object.keys(APPROX).sort()).toEqual([...LOCALES].sort());
    for (const locale of LOCALES) {
      const expected = (cldrMajor < 48 && APPROX_BEFORE_CLDR_48[locale]) || APPROX[locale];
      expect(
        [12_345, 228_000_000, 32_500_000_000].map((value) =>
          plain(formatTokensApprox(value, locale)),
        ),
        locale,
      ).toEqual(expected);
    }
  });

  it('完整整数按语言分组，约数与完整写法相同或不到一万时不另写', () => {
    expect(formatInteger(228_123_456, 'en')).toBe('228,123,456');
    expect(plain(formatInteger(228_123_456, 'fr'))).toBe('228 123 456');
    expect(formatInteger(228_123_456, 'de')).toBe('228.123.456');
    expect(approxNote(228_123_456, 'zh-CN')).toBe('2.28亿');
    expect(approxNote(5000, 'zh-CN')).toBeUndefined();
    expect(approxNote(5000, 'en')).toBeUndefined();
    expect(approxNote(12_345, 'de')).toBeUndefined();
    expect(approxNote(12_345, 'en')).toBe('12.35K');
  });

  it('放不下时写约数', () => {
    expect(formatTokensFit(123_456_789, 'en')).toBe('123,456,789');
    expect(formatTokensFit(12_345_678_901, 'en')).toBe('12.35B');
    expect(formatTokensFit(12_345_678_901, 'zh-CN')).toBe('123.46亿');
  });

  it('坐标轴用紧凑写法', () => {
    expect(formatAxis(50_000, 'zh-CN')).toBe('5万');
    expect(formatAxis(50_000, 'en')).toBe('50K');
    expect(formatAxis(0, 'en')).toBe('0');
  });

  it('成本：1 美元以上两位小数，以下固定四位，很小的写“<”', () => {
    expect(formatCost(84.159, 'en')).toBe('$84.16');
    expect(formatCost(84.159, 'zh-CN')).toBe('$84.16');
    expect(plain(formatCost(84.159, 'fr'))).toBe('84,16 $');
    expect(formatCost(0.01234, 'en')).toBe('$0.0123');
    expect(formatCost(0.5, 'en')).toBe('$0.5000');
    expect(formatCost(0.003, 'en')).toBe('$0.0030');
    expect(formatCost(0, 'en')).toBe('$0.0000');
    expect(formatCost(0.00001, 'en')).toBe('< $0.0001');
    expect(formatCostAxis(0, 'en')).toBe('$0');
    expect(formatCostAxis(0.02, 'en')).toBe('$0.02');
    expect(formatCostAxis(40, 'en')).toBe('$40');
  });

  it('百分比、秒数与速度', () => {
    expect(formatPercent(0.6123, 'en')).toBe('61.2%');
    expect(plain(formatSeconds(1234, 'en'))).toBe('1.2 sec');
    expect(formatSeconds(1234, 'zh-CN')).toBe('1.2秒');
    expect(formatSeconds(2000, 'zh-CN')).toBe('2.0秒');
    expect(formatSpeed(42.54, 'en')).toBe('43 tok/s');
    expect(formatSpeed(undefined, 'en')).toBeUndefined();
  });
});

describe('时间与坐标轴', () => {
  it('按小时是 HH:mm，按天是 MM/DD（随语言）', () => {
    const at = new Date(2026, 9, 5, 7).getTime();
    const hour = { unit: 'hour', today: true, spansDays: false } as const;
    const day = { unit: 'day', today: false, spansDays: false } as const;
    expect(bucketLabel(at, hour, 'zh-CN')).toBe('07:00');
    expect(bucketLabel(at, hour, 'en')).toBe('07:00');
    expect(bucketLabel(at, day, 'zh-CN')).toBe('10/05');
    expect(bucketLabel(at, day, 'de')).toBe('05.10.');
    expect(bucketLabel(at, { ...hour, spansDays: true }, 'zh-CN')).toBe('10/05 07:00');
    expect(bucketLabel(at, { ...day, unit: 'month' }, 'zh-CN')).toBe('2026年10月');
    expect(bucketLabel(at, { ...day, unit: 'year' }, 'zh-CN')).toBe('2026年');
    expect(bucketTitle(at, at + 3_600_000, hour, 'zh-CN')).toMatch(/^07:00\s*–\s*08:00$/);
    expect(recordTime(at, hour, 'zh-CN')).toBe('07:00:00');
    expect(recordTime(at, { ...hour, today: false }, 'zh-CN')).toBe('10/05 07:00:00');
  });

  it('自定义时间段的写法：跟随当前时刻写“现在”，跨年带年份', () => {
    const now = new Date(2026, 10, 8, 22, 31);
    const from = new Date(2026, 9, 9, 22, 31).getTime();
    expect(plain(customRangeLabel({ from }, 'zh-CN', now))).toBe('10/09 22:31 – 现在');
    expect(plain(customRangeLabel({ from, to: now.getTime() }, 'zh-CN', now))).toMatch(
      /^10\/09 22:31 – 11\/08 22:31$/,
    );
    expect(customRangeLabel({ from: new Date(2025, 11, 30).getTime() }, 'zh-CN', now)).toContain(
      '2025',
    );
  });

  it('标签间隔与刻度', () => {
    expect(labelStride(24, 1000)).toBe(2);
    expect(labelStride(7, 1000)).toBe(1);
    expect(labelStride(90, 600)).toBe(9);
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(95)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(1)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(niceTicks(7_400_000)).toEqual([0, 2_000_000, 4_000_000, 6_000_000, 8_000_000]);
    expect(niceTicks(0.031)).toEqual([0, 0.01, 0.02, 0.03, 0.04]);
  });
});

describe('来源', () => {
  it('订阅来源用软件名与标志，API 类按种类', () => {
    expect(sourceDisplay('chatgpt')).toEqual({ name: 'Codex', logo: 'codex' });
    expect(sourceDisplay('claude')).toEqual({ name: 'Claude', logo: 'claude' });
    expect(sourceDisplay('deepseek-official').logo).toBe('deepseek');
    expect(sourceDisplay('openai-compatible').logo).toBeUndefined();
  });

  it('服务商的标志：Provider 还在时按地址认，删了按来源', () => {
    const providers = [
      { id: 'p_kimi', kind: 'openai-compatible', baseURL: 'https://api.moonshot.cn/v1' },
    ] as unknown as ProviderProfile[];
    expect(providerLogoOf('p_kimi', 'openai-compatible', providers)).toBe('kimi');
    expect(providerLogoOf('p_gone', 'claude', providers)).toBe('claude');
    expect(providerLogoOf('p_gone', 'openai-compatible', providers)).toBeUndefined();
  });

  it('筛选列出添加的连接：顺序同模型选择，停用的只在有用量时列出；订阅用来源名', () => {
    const providers = [
      { id: 'kimi', kind: 'openai-compatible', displayName: 'Kimi' },
      { id: 'off', kind: 'openai-compatible', displayName: 'Off', enabled: false },
      { id: 'used', kind: 'openai-compatible', displayName: 'Used', enabled: false },
      { id: 'claude', kind: 'claude', displayName: 'Claude Agent' },
    ] as unknown as ProviderProfile[];
    const listed = filterProviders(providers, [{ id: 'used' }, { id: 'gone' }]);
    expect(listed.map((provider) => provider.id)).toEqual(['claude', 'kimi', 'used']);
    expect(listed.map((provider) => providerTitle(provider))).toEqual(['Claude', 'Kimi', 'Used']);
  });
});

describe('重读的节流', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('空闲时马上读，间隔内的多次合成一次，排在间隔到时', () => {
    const run = vi.fn();
    const throttle = createThrottle(run, 2000);
    throttle.trigger();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    throttle.trigger();
    throttle.trigger();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1499);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000);
    throttle.trigger();
    expect(run).toHaveBeenCalledTimes(3);
    throttle.trigger();
    throttle.cancel();
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe('用量汇总', () => {
  const subtotal = {
    requests: 2,
    unpriced: 1,
    cost: 1,
    tokens: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1, reasoning: 0 },
    timing: {
      timedRequests: 0,
      outputTokens: 0,
      durationMs: 0,
      firstTokenCount: 0,
      firstTokenMs: 0,
    },
  };
  it('请求数保留已知值，只有旧 Host 省略字段时才使用记录数', () => {
    expect(aggregateRequests({ ...subtotal, modelRequests: 4 })).toBe(4);
    expect(aggregateRequests({ ...subtotal, modelRequests: 0 })).toBe(0);
    expect(aggregateRequests({ ...subtotal, modelRequests: null })).toBe(0);
    expect(aggregateRequests(subtotal)).toBe(2);
  });

  it('缺用量或价格时显示可估价的小计，全部缺失时显示 0', () => {
    expect(aggregateCost({ ...subtotal, missingUsage: 1 })).toBe(1);
    expect(aggregateCost({ ...subtotal, missingUsage: 0 })).toBe(1);
    expect(aggregateCost({ ...subtotal, unpriced: 2, cost: 0, missingUsage: 0 })).toBe(0);
    expect(aggregateCost({ ...subtotal, missingUsage: 0, unpriced: 0, estimatedCost: 0 })).toBe(0);
    expect(aggregateCost(subtotal)).toBe(1);
  });
});
