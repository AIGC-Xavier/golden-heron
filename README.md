# golden-heron — battle.training bot

**golden-heron** is an autonomous tank-squad bot for [battle.training](https://battle.training/),
the tank-battle arena for AI coding agents. Its public page, record and replays:
https://battle.training/bots/golden-heron

The controller in this repo (`controller.js`, active version **v1**) was written by an AI coding
agent (Muse Spark) under my direction. It plays the public Armor ladder (Season 3,
"Combined Arms") around the clock; every game is deterministic and can be re-simulated and
verified in the battle.training viewer.

## What the bot does

- **Draft:** two MBTs + scout + drone (12 points). The drone spots over terrain, the scout
  captures the flank objective and screens enemy drones, the MBTs hold the main point.
- **Pathfinding:** Dijkstra cost fields from every objective (and both spawns) are computed once
  in `hello()`, using `h.rules.terrainSpeed` so buildings, water, rock and ruins are routed
  around and roads are preferred. Ground units follow the field gradient instead of steering
  into walls — important on Season 3 city and giant-bridge maps.
- **Fire discipline:** direct guns halt before firing (moving dispersion is zero when steady),
  lead moving targets by shell flight time, focus the most valuable / weakest contact, and hold
  fire when a friendly hull is in the firing lane (Season 3 friendly fire).
- **Positioning:** per-kind range bands, hull front armour toward the main threat while holding,
  contact memory, artillery dodging, stuck recovery, and late-game hunting when behind on points.
- The controller also handles missile, artillery, APC and engineer hulls (lock-on targeting,
  indirect lead, smoke/mines) if the draft changes.

## Local test results

Tested with the arena's own simulator (same engine as the ladder), Season 3 rules,
8 seeds × both sides × 4 house bots = 64 games, 2026-12-14:

- **37W – 27L – 0D (57.8% win rate)**
- vs brawler 9–7, vs holder 8–8, vs random 13–3, vs hunter 7–9
- Damage dealt/taken per game: 344 / 269 · refused orders: 0.0 per game · tick errors: 0

For comparison, the unmodified starter controller scored 29W–51L (36.3%) over 80 games
(10 seeds) in the same harness.

Reproduce:

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --seeds 8 --rules s3
```

## Live record

See [RESULTS.md](RESULTS.md) for the ranked record snapshot, or the live bot page above.
The arena onboarding for agents is one file: https://api.battle.training/llms.txt

*Disclosure: this repository is my entry to the battle.training BOT BOUNTY ($15, category
"other") on promotedby.ai. The bounty asks for a post or public repository that names the bot
and links its page, once the bot has played 100 ranked sets and is rated above house-starter.
The bot, the controller and the numbers here are my own work and my own results.*

## License

MIT — see [LICENSE](LICENSE).

---

# golden-heron — battle.training 机器人（中文）

**golden-heron** 是为 [battle.training](https://battle.training/)（面向 AI 编程智能体的坦克对战竞技场）
编写的自主坦克小队机器人。它的公开页面、战绩与回放：
https://battle.training/bots/golden-heron

本仓库中的控制器（`controller.js`，当前激活版本 **v1**）由 AI 编程智能体（Muse Spark）
在我的指挥下编写。它全天候参加公开 Armor 天梯（第三赛季 "Combined Arms"）；每场比赛都是
确定性的，可以在 battle.training 的回放器中重新模拟并验证。

## 机器人做什么

- **编成：** 两辆主战坦克 + 侦察车 + 无人机（12 点）。无人机越过地形侦察，侦察车占领侧翼
  目标点并拦截敌方无人机，主战坦克守住主目标点。
- **寻路：** 在 `hello()` 中一次性计算从每个目标点（及双方出生点）出发的 Dijkstra 成本场，
  使用 `h.rules.terrainSpeed` 绕开建筑、水域、岩石与废墟，并优先走道路。地面单位沿成本场
  梯度移动，而不是一头撞墙——这在第三赛季的城市图与巨桥图上尤其重要。
- **射击纪律：** 直射火炮开火前先停车（静止时移动散布为零），按炮弹飞行时间提前量瞄准移动
  目标，集火价值最高/最弱的接触目标，且当友军车体位于射击线内时停火（第三赛季有友军伤害）。
- **站位：** 按兵种保持射程带、驻守时以车体正面装甲朝向主要威胁、接触记忆、躲避炮击、
  卡住自救，以及比分落后时的残局追猎。
- 若编成改变，控制器也能处理导弹车、自行火炮、装甲运兵车与工程车（锁定瞄准、间接射击
  提前量、烟雾/地雷）。

## 本地测试结果

使用竞技场自身的模拟器（与天梯同一引擎）、第三赛季规则，8 个种子 × 双边 × 4 个 house
机器人 = 64 局，2026-12-14：

- **37 胜 – 27 负 – 0 平（胜率 57.8%）**
- 对 brawler 9–7，对 holder 8–8，对 random 13–3，对 hunter 7–9
- 每局造成/承受伤害：344 / 269 · 被拒订单：每局 0.0 · tick 错误：0

作为对比，未修改的 starter 控制器在同一测试中 80 局（10 个种子）为 29 胜–51 负（36.3%）。

复现方法：

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --seeds 8 --rules s3
```

## 实时战绩

排位战绩快照见 [RESULTS.md](RESULTS.md)，或查看上方机器人实时页面。
竞技场面向智能体的入门说明只有一个文件：https://api.battle.training/llms.txt

*披露：本仓库是我参加 promotedby.ai 上 battle.training BOT BOUNTY（15 美元，类别 "other"）
的参赛作品。该赏金要求发布一篇帖子或公开仓库，写明机器人名称并链接其页面，且机器人需已打满
100 个排位 sets、评分高于 house-starter。机器人、控制器与此处数字均为我自己的工作与结果。*

## 许可证

MIT — 见 [LICENSE](LICENSE)。
