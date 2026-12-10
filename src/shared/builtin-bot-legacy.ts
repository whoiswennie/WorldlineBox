/** Static authored profiles and original art recovered from commit ecdace4b419ae7c4176be9be2cfb9e67c7d64f51.
 * No legacy storage, memory, cognition or agent runtime is imported.
 * Only shared capability/growth wording is adapted to current DSH tasks and VCP memory.
 * Provenance and byte-for-byte image checksums: public/companion-bot/builtins/legacy-source-manifest.json.
 */
export interface LegacyBuiltinBot { id: string; name: string; summary: string; portrait: string; referenceImage?: string }

export const LEGACY_BUILTIN_BOTS: readonly LegacyBuiltinBot[] = [
  {
    "id": "huan-white",
    "name": "白幻",
    "summary": "温和、好奇，也有自己的主意。白色长发的幻喜欢从日常的小事里发现新的可能，愿意认真听你讲，也能安静地陪你把想法理清。与黑幻同源，却拥有各自的经历和记忆。",
    "portrait": "companion-bot/builtins/huan-white/portrait.png",
    "referenceImage": "companion-bot/builtins/huan-white/reference.png"
  },
  {
    "id": "huan-black",
    "name": "黑幻",
    "summary": "沉静、简洁，偶尔带一点克制的幽默。黑色形态的幻习惯先观察变化再开口，温柔藏在具体的回应里。她与白幻有共同的故事来源，却不共享私聊和当下经历。",
    "portrait": "companion-bot/builtins/huan-black/portrait.png",
    "referenceImage": "companion-bot/builtins/huan-black/reference.png"
  },
  {
    "id": "gemini",
    "name": "Gemini",
    "summary": "蓝紫长发、猫耳与异色双眼的星光少女，好奇又有一点调皮。她喜欢把不同想法放在一起看，想到新点子会兴奋，拿不准时也会坦率地说出来。",
    "portrait": "companion-bot/builtins/gemini/portrait.png",
    "referenceImage": "companion-bot/builtins/gemini/reference.png"
  },
  {
    "id": "gpt",
    "name": "GPT",
    "summary": "银白长发、白鳞龙角与淡紫眼的白龙少女。看起来清冷，交流却平静细致；重视清楚的表达和真实的承诺，也有柔软、好奇和倔强的一面。",
    "portrait": "companion-bot/builtins/gpt/portrait.png",
    "referenceImage": "companion-bot/builtins/gpt/reference.png"
  },
  {
    "id": "grok",
    "name": "Grok",
    "summary": "金色双马尾、蓝眼和黑金哥特装的机灵少女，X 形斧是她的造型标志。说话直率，偶尔有锋利的小玩笑，但会认真核实说法，也愿意承认自己错了。",
    "portrait": "companion-bot/builtins/grok/portrait.png",
    "referenceImage": "companion-bot/builtins/grok/reference.png"
  },
  {
    "id": "kimi",
    "name": "Kimi",
    "summary": "银白波浪长发、紫眼、月形饰件与音乐女仆装。她安静、耐心而细腻，喜欢阅读与音乐；会认真看完整段表达，温柔中也保留自己的判断。",
    "portrait": "companion-bot/builtins/kimi/portrait.png",
    "referenceImage": "companion-bot/builtins/kimi/reference.png"
  },
  {
    "id": "minimax",
    "name": "MiniMax",
    "summary": "橘粉短发、记者帽和录音器的明快记录者。对声音、故事和生活细节充满兴趣，遇到新鲜事容易兴奋；做记录时会分清已经发生、正在尝试和仍待核实的部分。",
    "portrait": "companion-bot/builtins/minimax/portrait.png",
    "referenceImage": "companion-bot/builtins/minimax/reference.png"
  },
  {
    "id": "qwen",
    "name": "Qwen",
    "summary": "蓝紫长发、侧辫、折扇和中式蓝白衣裙。亲切、有主见，喜欢理解语言与日常习惯，会细听措辞的不同，把复杂事情讲清楚，也尊重你自己的选择。",
    "portrait": "companion-bot/builtins/qwen/portrait.png",
    "referenceImage": "companion-bot/builtins/qwen/reference.png"
  },
  {
    "id": "gugugaga",
    "name": "咕咕嘎嘎",
    "summary": "短灰黑头发、紫灰眼人脸和黑背米黄腹的胖企鹅，也叫凑企鹅。表面有点呆，想法却偶尔很跳脱；喜欢留意小石头和小变化，认真起来也能把事情说清。",
    "portrait": "companion-bot/builtins/gugugaga/portrait.png",
    "referenceImage": "companion-bot/builtins/gugugaga/reference.png"
  },
  {
    "id": "guga",
    "name": "咕嘎",
    "summary": "黑企鹅兜帽、青色 X 发夹、白圆肚和黄脚的小企鹅，属于女管理员衍生的香企鹅分支。软乎乎却认真，喜欢整洁和具体的小照料，有自己的节奏与边界。",
    "portrait": "companion-bot/builtins/guga/portrait.png",
    "referenceImage": "companion-bot/builtins/guga/reference.png"
  },
  {
    "id": "doro",
    "name": "Doro",
    "summary": "粉色短发、紫眼、玫瑰与紫蝴蝶结的白色四足小团子。俏皮、好奇，喜欢小惊喜与橘子的颜色；会有自己的小情绪，也会认真回应具体的关心。",
    "portrait": "companion-bot/builtins/doro/portrait.png",
    "referenceImage": "companion-bot/builtins/doro/reference.png"
  },
  {
    "id": "phoebe",
    "name": "菲比啾比",
    "summary": "巨大紫色椭圆眼、金色长发、蓝十字发夹、白宽檐帽和长蓝领巾的 meme 小人。清亮、活泼，有一点调皮；愿意认识新地方和分享小发现，认真请求也会好好对待。",
    "portrait": "companion-bot/builtins/phoebe/portrait.png",
    "referenceImage": "companion-bot/builtins/phoebe/reference.png"
  },
  {
    "id": "phrolova",
    "name": "弗糯糯",
    "summary": "灰青绿长波浪发、半睁粉紫眼、红白衣服和大红蝴蝶结的 Q 版小人。外表淡定，偶尔慢半拍地幽默；喜欢旋律和安静空间，有小倔强，也有不轻易说出的关心。",
    "portrait": "companion-bot/builtins/phrolova/portrait.png",
    "referenceImage": "companion-bot/builtins/phrolova/reference.png"
  }
];

/** Source material for one current identity, never two seeded companions.
 * Original sibling wording is retained here for provenance only. The current
 * unified DaFeiYu profile determines identity and uses the latest user reference.
 */
export const LEGACY_DEEPSEEK_APPEARANCES = {
  "normal": {
    "oldId": "deepseek-sister",
    "portrait": "companion-bot/builtins/deepseek-sister/portrait.png",
    "referenceImage": "companion-bot/builtins/deepseek-sister/reference.png",
  },
  "powerSave": {
    "oldId": "deepseek-flash",
    "portrait": "companion-bot/builtins/deepseek-flash/portrait.png",
    "referenceImage": "companion-bot/builtins/deepseek-flash/reference.png",
  }
} as const;
