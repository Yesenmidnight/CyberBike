# 长安夜雨 · CyberBike

**[▶ 立即试玩](https://yesenmidnight.github.io/CyberBike/)**　·　[自动巡航观赛](https://yesenmidnight.github.io/CyberBike/?cruise=1)

从朱雀干道发车，穿过西市的霓虹招牌和盘旋的立交。选一位车手，在 2.109 公里的雨夜赛道上与六名对手同场竞速，也可以下车，步行探索长安。

[![实机画面 · 骑手驾驶朱漆磁轮穿过西市弯道](docs/west-market.jpg)](https://yesenmidnight.github.io/CyberBike/)

推荐用支持 WebGL 2 的桌面浏览器，开启硬件加速。完整游戏资源约 132 MB，首次进入请等待城市和车辆加载。

## 先跑一圈

按 **W** 快速发车，倒计时结束后持续给油。临近弯心时按住 **A** 或 **D** 压弯，轻点 **空格** 起漂，出弯后按 **Shift** 加速。按 **C** 可以比较标准追尾与低机位视角。

| 场景 | 键盘操作 |
| --- | --- |
| 首页 | W 或 Enter 快速发车，G 选人，E 自由探索，V 自动巡航 |
| 车手整备 | A / D 或方向键切换七位车手，Tab 切镜头。赤影可按 1 / 2 / 3 切换 M6 / M2 / M1 |
| 竞速 | W 油门，S 刹车，A / D 转向，空格漂移，Shift 氮气，C 切视角，Esc 暂停 |
| 自由探索 | WASD 移动，Alt 慢走，Shift 冲刺，空格跳跃或翻滚，Q / E 转向，F 上下车，R 回车旁 |
| 完赛战报 | Enter 再战，G 换人，E 自由探索，Esc 回首页 |

想换人继续逛街，在探索中按 **G**，选好车手后按 **Enter** 继续探索。也可以从首页按 **G** 选人后按 **E** 进入探索。

## 本地运行

在 Node.js 24 和 npm 环境下进入仓库根目录，运行以下命令。项目会自动把依赖安装到 `web_race/review/node_modules/`。

```sh
cd web_race
npm test
npm run build
npm run dev
```

开发服务位于 [127.0.0.1:18770](http://127.0.0.1:18770/)。如需运行构建成品，在 Windows 上安装 Python 3 后，回到仓库根目录双击 `启动_长安夜雨_完整整合版.cmd`。也可运行 `python serve_integrated.py`，它会打开 [127.0.0.1:18780](http://127.0.0.1:18780/)。

## 发布与许可

- `main` 保存可独立构建的游戏源码、资源、测试和本地启动器。车手资料见 [roster.ts](web_race/src/roster.ts)，模式切换见 [director.ts](web_race/src/director.ts)，计时和排名见 [timing.ts](web_race/src/timing.ts)。
- [GitHub Pages](https://yesenmidnight.github.io/CyberBike/) 从 [gh-pages 分支](https://github.com/Yesenmidnight/CyberBike/tree/gh-pages) 根目录发布。更新试玩版时将 `web_race/dist/` 的内容同步到该分支，保留 `.nojekyll` 与许可证。
- [项目许可证](LICENSE) · [第三方组件许可](web_race/public/licenses/) · [字体与 OFL 许可](web_race/public/optic/)
