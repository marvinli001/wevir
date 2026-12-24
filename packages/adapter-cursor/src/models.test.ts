import { describe, expect, it } from 'vitest';
import { accountModels, modelSelection } from './models.js';
import { FAKE_MODELS } from './test-fixtures/fake-sdk.js';

describe('Cursor 的模型', () => {
  it('第一个是 Auto（默认）；推理档位只取 effort 参数里 Wevir 认识的；SDK 的 default 与重复、空的去掉', () => {
    const models = accountModels([
      ...FAKE_MODELS,
      { id: 'default', displayName: 'Default' },
      { id: 'gpt-6', displayName: 'GPT-6 again' },
      { id: ' ', displayName: 'Blank' },
      {
        id: 'sonnet',
        displayName: 'Sonnet',
        parameters: [{ id: 'reasoning', values: [{ value: 'HIGH' }, { value: 'off' }] }],
      },
    ]);
    expect(models).toEqual({
      defaultModelId: 'auto',
      models: [
        { id: 'auto', displayName: 'Auto' },
        {
          id: 'composer-2',
          displayName: 'Composer 2',
          reasoningEfforts: ['low', 'medium', 'high'],
          supportsFast: true,
        },
        { id: 'gpt-6', displayName: 'GPT-6' },
        { id: 'sonnet', displayName: 'Sonnet', reasoningEfforts: ['off', 'high'] },
      ],
    });
  });

  it.each([
    ['claude-opus-5-6', ['low', 'medium', 'high', 'xhigh', 'max']],
    ['claude-sonnet-5-6', ['low', 'medium', 'high', 'xhigh', 'max']],
    ['gemini-4-carbon', ['low', 'medium', 'high']],
    ['gemini-helium', ['minimal', 'low', 'medium', 'high', 'xhigh']],
  ] as const)('%s 按目录列出 reasoning_effort，换档保留默认上下文', (id, levels) => {
    const catalog = [
      {
        id,
        displayName: id,
        parameters: [
          { id: 'context', values: [{ value: '300k' }, { value: '1m' }] },
          { id: 'reasoning_effort', values: levels.map((value) => ({ value })) },
        ],
        variants: [
          {
            displayName: id,
            isDefault: true,
            params: [
              { id: 'context', value: '1m' },
              { id: 'reasoning_effort', value: 'high' },
            ],
          },
        ],
      },
    ];
    expect(accountModels(catalog).models[1]?.reasoningEfforts).toEqual(levels);
    for (const value of levels) {
      expect(modelSelection(id, value, undefined, catalog).params).toEqual([
        { id: 'reasoning_effort', value },
        { id: 'context', value: '1m' },
      ]);
    }
  });

  it('Cursor 的 none 和 extra-high 显示为 off 和 xhigh，发给 SDK 时用原值', () => {
    const id = 'gpt-5.5';
    const values = [{ value: 'none' }, { value: 'high' }, { value: 'extra-high' }];
    const catalog = [{ id, displayName: id, parameters: [{ id: 'reasoning', values }] }];
    expect(accountModels(catalog).models[1]?.reasoningEfforts).toEqual(['off', 'high', 'xhigh']);
    expect(modelSelection(id, 'off', undefined, catalog).params).toEqual([
      { id: 'reasoning', value: 'none' },
    ]);
    expect(modelSelection(id, 'xhigh', undefined, catalog).params).toEqual([
      { id: 'reasoning', value: 'extra-high' },
    ]);
  });

  it('选择：auto 交给 SDK 是 default；档位换成模型自己的参数 ID 与原值，模型没有这个参数或不认识时不带', () => {
    expect(modelSelection('auto', undefined, undefined, FAKE_MODELS)).toEqual({ id: 'default' });
    expect(modelSelection('composer-2', 'high', undefined, FAKE_MODELS)).toEqual({
      id: 'composer-2',
      params: [
        { id: 'effort', value: 'high' },
        { id: 'fast', value: 'false' },
      ],
    });
    // 不认识的档位按没选：带默认变体的档位。
    expect(modelSelection('composer-2', 'xhigh', undefined, FAKE_MODELS)).toEqual({
      id: 'composer-2',
      params: [
        { id: 'fast', value: 'false' },
        { id: 'effort', value: 'medium' },
      ],
    });
    expect(modelSelection('gpt-6', 'high', true, FAKE_MODELS)).toEqual({ id: 'gpt-6' });
    expect(modelSelection('composer-2', 'high', true, undefined)).toEqual({ id: 'composer-2' });
  });

  it('快速模式（0.148.0）：有 fast 参数的模型 supportsFast，默认变体带 fast: true 的 fastByDefault；选择时明确带 true / false', () => {
    const fastByDefault = {
      id: 'composer-2.5',
      displayName: 'Composer 2.5',
      parameters: [{ id: 'fast', values: [{ value: 'false' }, { value: 'true' }] }],
      variants: [
        { displayName: 'Composer 2.5', isDefault: true, params: [{ id: 'fast', value: 'true' }] },
      ],
    };
    const odd = {
      id: 'odd',
      displayName: 'Odd',
      parameters: [{ id: 'fast', values: [{ value: 'turbo' }] }],
    };
    expect(accountModels([fastByDefault, odd]).models.slice(1)).toEqual([
      { id: 'composer-2.5', displayName: 'Composer 2.5', supportsFast: true, fastByDefault: true },
      { id: 'odd', displayName: 'Odd' },
    ]);
    expect(modelSelection('composer-2', undefined, true, FAKE_MODELS)).toEqual({
      id: 'composer-2',
      params: [
        { id: 'fast', value: 'true' },
        { id: 'effort', value: 'medium' },
      ],
    });
  });

  it('没选的参数带默认变体里的值（有的套餐不接受留空的参数）；快速模式没选时是 false；默认变体没给值或值不在列表里的不带', () => {
    const catalog = [
      {
        id: 'grok-4.5',
        displayName: 'Grok 4.5',
        parameters: [
          { id: 'effort', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
          { id: 'fast', values: [{ value: 'false' }, { value: 'true' }] },
          { id: 'context', values: [{ value: '200k' }, { value: '1m' }] },
          { id: 'thinking', values: [{ value: 'on' }, { value: 'off' }] },
          { id: 'mode', values: [{ value: 'a' }] },
        ],
        variants: [
          {
            displayName: 'Grok 4.5 High Fast 1M',
            isDefault: true,
            params: [
              { id: 'effort', value: 'high' },
              { id: 'fast', value: 'true' },
              { id: 'context', value: '1m' },
              { id: 'mode', value: 'b' },
            ],
          },
          { displayName: 'Grok 4.5 Low', params: [{ id: 'thinking', value: 'off' }] },
        ],
      },
    ];
    expect(modelSelection('grok-4.5', undefined, undefined, catalog)).toEqual({
      id: 'grok-4.5',
      params: [
        { id: 'fast', value: 'false' },
        { id: 'effort', value: 'high' },
        { id: 'context', value: '1m' },
      ],
    });
    expect(modelSelection('grok-4.5', 'low', true, catalog)).toEqual({
      id: 'grok-4.5',
      params: [
        { id: 'effort', value: 'low' },
        { id: 'fast', value: 'true' },
        { id: 'context', value: '1m' },
      ],
    });
    expect(modelSelection('auto', undefined, undefined, catalog)).toEqual({ id: 'default' });
  });
});
