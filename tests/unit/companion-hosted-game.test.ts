import { expect, it } from 'vitest';
import { target } from '../helpers/companion-hosted-game';

it('checks the sender and assigned seat before counting a signed ballot', () => {
  const voter = {seat: 1, name: 'Claude'};
  expect(target('**1 号 · Claude，投 4 号。**\n我同意 2 号。', '投', voter)).toBe(4);
  expect(target('1号 Claude 投票：投四号。', '投', voter)).toBe(4);
  expect(target('1 号 · Grok，投 4 号。', '投', voter)).toBeUndefined();
  expect(target('2 号 · Claude，投 4 号。', '投', voter)).toBeUndefined();
  expect(target('2 号 · Grok投票：投 4 号。', '投', voter)).toBeUndefined();
  expect(target('> 1 号 · Claude，投 4 号。', '投', voter)).toBeUndefined();
  expect(target('1 号 · Claude，投 4 号。改投 3 号。', '投', voter)).toBeUndefined();
  expect(target('1 号 · Claude，投 4 号。投 3 号。', '投', voter)).toBeUndefined();
});

it('recognizes a ballot across Markdown without turning a heading or a quote into another vote', () => {
  expect(target('【4号 · 投票】\n1号，那半句我漏了。\n**投2号 Grok。**', '投')).toBe(2);
  expect(target('**投4号 Kimi。**\n最后，4号和5号都已投2号，所以我按证据投4号。', '投')).toBe(4);
  expect(target('【投票】\n2号，你说的那句“投4号”我记得。', '投')).toBeUndefined();
  expect(target('> 投2号\n3号，我还没想好。', '投')).toBeUndefined();
  expect(target('投2号。改投4号。', '投')).toBeUndefined();
  expect(target('投2号。投4号。', '投')).toBeUndefined();
  expect(target('3号 Kimi 投票：**投5号。**', '投')).toBe(5);
  expect(target('3号 Kimi 投票：**投5号。**\n我投5号。', '投')).toBe(5);
  expect(target('3号 Kimi 投票：投5号。投4号。', '投')).toBeUndefined();
  expect(target('刀 １ 号', '刀')).toBe(1);
  expect(target('查四号。', '查')).toBe(4);
});
