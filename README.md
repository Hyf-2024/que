# 好友麻将 · 微信横屏小游戏

支持双人十七步、三人麻将、四人日麻和四人瓦西子麻将。房主创建房间后，把房间号发给好友，人齐准备后即可开局。

[下载源码 ZIP](https://github.com/Hyf-2024/que/archive/refs/heads/main.zip) · [逐次更新记录](CHANGELOG.md) · [玩法与部署说明](quehun-miniapp/README.md) · [自动测试](https://github.com/Hyf-2024/que/actions/workflows/ci.yml)

![瓦西子麻将牌桌。三家明牌正面向上，自己的暗牌在右下角标有绿色「暗」字。](docs/screenshots/game-washizu.png)

*瓦西子麻将 · 横拖换位，向上出牌。本文截图来自浏览器预览，使用模拟牌局。*

## 怎么运行

### 只想看看界面

安装 Node.js 20 或更高版本。下载源码并解压，进入能看到本文件和 `quehun-miniapp` 的目录，在终端执行以下命令。预览和单元测试都无需安装第三方依赖。

```sh
cd quehun-miniapp
node preview/server.js
```

保持终端打开，在同一台电脑上访问 [预览首页](http://localhost:8787/#home)。也可直接打开 [瓦西子牌桌](http://localhost:8787/#game-washizu)、[十七步组牌](http://localhost:8787/#game-2-build) 或 [四人鸣牌](http://localhost:8787/#game-4-call)。按 `Ctrl+C` 关闭服务。

浏览器预览可以试拖手牌、看布局和切换场景。它使用模拟数据，无法创建真实的联机房间。

### 想和朋友开一桌

1. 用微信开发者工具导入解压后的 **`quehun-miniapp` 文件夹**，项目类型选「小游戏」。确认 [project.config.json](quehun-miniapp/project.config.json) 里的 AppID 是你有开发权限的小游戏。
2. 选择该小游戏的云开发环境，核对 [game-cloud.js](quehun-miniapp/miniprogram/utils/game-cloud.js) 顶部的 `CLOUD_ENV`。如果使用新环境，将它改为自己的环境 ID。
3. 按[运行步骤](quehun-miniapp/README.md#运行步骤)配置数据库。将 `rooms`、`games` 设为仅管理端可读写，`gameViews` 只允许玩家读取本人的视图，禁止客户端写入。
4. 分别右键 `cloudfunctions/room` 和 `cloudfunctions/game`，选择「上传并部署：云端安装依赖」。为 `game` 启用 [friendRoomClock 定时触发器](quehun-miniapp/cloudfunctions/game/config.json)，让全员离线时也能检查超时。默认每 30 秒执行一次，启用前核对云开发额度。
5. 横屏编译并预览。所有人使用同一云环境的同一版小游戏。房主选「创建房间」，其他人用房间号加入。两个人可先试十七步，瓦西子需要四个人。

> **已有旧版的玩家**　升级到瓦西子版本需要同步更新两个云函数、触发器和客户端。此次 README 更新只增加文档与截图，已部署该玩法版本的环境无需重复部署。

## 最近改了什么

[第 6 次上传](CHANGELOG.md) 增加本页和运行指南。最近一次玩法更新为 [第 5 次上传](https://github.com/Hyf-2024/que/commit/a7ce3af125904df6ab42396af67d4db96dd8daa1)。

| 功能 | 现在可以做什么 |
| --- | --- |
| 瓦西子麻将 | 每种牌三明一暗，乱序起手，从公共牌池随机摸牌。点「明牌总览」可看其他三家，也能看到自己向对手公开的牌序。 |
| 理牌 | 横拖换位或点「一键理牌」。瓦西子在松手后同步排列，暗牌只显示牌背。普通三人和四人局只改变自己的显示顺序。 |
| 限时操作 | 出牌和鸣牌倒计时放到桌面中央，最后 3 秒转红。打开面板时仍能在顶部看时间。 |
| 双人十七步 | 拖入或拖出选中区，锁定想保留的牌，比较均衡、高番和宽听方案。同一轮可恢复组牌草稿。 |
| 好友房 | 可复制房号、提醒准备、查看连接状态、局内退出或发起 30 秒解散投票。连续 10 分钟没有真人有效操作会自动解散。 |

**瓦西子理牌提示**　对手能看到明牌之间的暗牌位置。使用一键理牌后，对手可能根据排列推测暗牌范围。

| 四人局 · 最后 3 秒 | 十七步 · 比较组牌方案 |
| :---: | :---: |
| ![中央倒计时转红](docs/screenshots/game-4-urgent.png) | ![均衡、高番、宽听三种推荐](docs/screenshots/game-2-build-suggest.png) |

## 验证代码

在 `quehun-miniapp` 目录运行。模拟对局使用内存数据库，无需微信云环境。

```sh
npm test
node scripts/sim-game.js washizu 1
```

把 `washizu` 换成 `2`、`3` 或 `4` 可分别模拟十七步、三人或普通四人局。最后的数字是模拟局数。

项目基于 [YYC2/que](https://github.com/YYC2/que) 修改。历次上传内容与对应提交见 [CHANGELOG.md](CHANGELOG.md)。
