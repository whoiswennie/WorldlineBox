import { expect, it } from 'vitest';
import { parseWorkNote } from '../../src/shared/topic-work';

it('turns a natural work note into executor steps from @mentions', () => {
  const parsed = parseWorkNote(
    '请让 @Codex 做首页实现，@月见八千代 负责检查文案和交互。',
    [
      { executor: 'self', label: '大肥鱼' },
      { executor: 'cli:codex', label: 'Codex' },
      { executor: 'peer:moon', label: '月见八千代' },
    ],
  );
  expect(parsed.goal).toContain('@Codex');
  expect(parsed.mentions.map(item => item.executor)).toEqual(['cli:codex', 'peer:moon']);
  expect(parsed.steps.map(item => item.executor)).toEqual(['cli:codex', 'peer:moon']);
  expect(parsed.steps[0]?.instruction).toContain('首页实现');
  expect(parsed.steps[1]?.instruction).toContain('检查文案');
});

it('defaults an unmentioned note to the current companion', () => {
  const parsed = parseWorkNote('把导出的图片列出待修复项', [{ executor: 'self', label: '大肥鱼' }]);
  expect(parsed.mentions).toEqual([]);
  expect(parsed.steps).toEqual([{ executor: 'self', instruction: '把导出的图片列出待修复项', after: [] }]);
});
