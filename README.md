# ChaseGamePlatform

ChaseGamePlatform 是 `ChaseGameCore` 的本地研究界面。它把环境配置、实时观测、
动作控制、基线策略和逐帧回放放进一个浏览器工作台，让追逐智能体研究不再依赖
腾讯开悟平台、厂商镜像或闭源 IPC。

它与 `ChaseGameCore` 保持清晰边界：平台只调用独立环境公开的
`reset` / `step` / `render_state` / `replay_document` 接口，不复制第三方源码、
二进制、地图或素材。

## 现在能做什么

- 在浏览器中观察 128×128 完整地图、21×21 局部视野和全部实体状态；
- 配置地图、随机种子、回合步数、宝箱、Buff、怪物时序和追击规则；
- 用键盘或八方向动作面板执行移动与闪现；
- 运行“启发式寻宝”和“合法动作随机”两个轻量基线；
- 查看分数、威胁距离、闪现冷却、Buff、执行延迟和环境事件；
- 导出 `chase-gamecore-replay/v1` JSON，并离线导入、拖动或播放回放；
- 全部逻辑在本机执行，不需要账号、云服务或网络连接。

## 快速开始

要求：

- Python 3.11 或更高版本；
- `ChaseGamePlatform` 与 `ChaseGameCore` 位于同一父目录。

在 PowerShell 中运行：

```powershell
cd P:\Repos\ChaseGamePlatform
pwsh .\start.ps1
```

脚本会寻找相邻的 `P:\Repos\ChaseGameCore`，启动
`http://127.0.0.1:8765` 并打开默认浏览器。停止服务时按 `Ctrl+C`。

不希望自动打开浏览器：

```powershell
pwsh .\start.ps1 -NoOpen
```

也可以显式指定核心仓库：

```powershell
$env:PYTHONPATH = "$PWD\src"
python -m chase_game_platform --core-path P:\Repos\ChaseGameCore --open
```

项目没有必选第三方 Python 或前端依赖，不需要 `npm install`。

## 操作

| 输入 | 动作 |
|---|---|
| `W` / `A` / `S` / `D` | 上、左、下、右移动 |
| `Q` / `E` / `Z` / `C` | 四个斜向移动 |
| `Shift` + 方向键 | 沿对应方向闪现 |
| `F` | 切换动作面板的移动 / 闪现模式 |
| `Space` | 运行或暂停所选自动基线 |

页面会记住上次成功创建回合时使用的参数。修改参数后点“创建回合”会得到一个
全新的、从第 0 回合开始的确定性会话；“同配置重置”会进入当前会话的下一个
确定性回合。

## 回放

“导出 JSON”会保存完整地图、规则、种子和每一帧状态。导入回放后，页面进入
只读回放模式；此时不会调用核心，也不会改变仍在内存中的实时会话。点击
“返回实时”即可继续操作。

回放格式来自 `ChaseGameCore` 的公开协议：

```text
chase-gamecore-replay/v1
├── metadata  环境、地图来源、种子、完整规则
├── map       128×128 0/1 栅格
└── frames    英雄、怪物、宝箱、Buff、动作、分数和事件
```

## 研究边界

这个仓库提供交互、观测与实验回放，不是完整的分布式强化学习训练平台。训练器、
评估器或模型可以继续直接使用 `ChaseGameCore.reset()` / `step()`，也可以在后续
通过平台自己的公开接口接入；不应重新引入 `kaiwudrl`、`common_python`、私有 ZMQ
协议或厂商二进制。

默认服务只监听 `127.0.0.1`，没有身份认证或 TLS。若要跨机器访问，应在受控网络
中放到带认证的反向代理之后，不要直接暴露到公网。

## 开发与验证

从源码运行测试：

```powershell
$env:PYTHONPATH = "$PWD\src"
python -m unittest discover -s tests -v
```

后端使用 Python 标准库 `ThreadingHTTPServer`，前端是原生 HTML/CSS/JavaScript；
浏览器和 API 同源，因此不需要放宽 CORS。静态资源使用固定路由，并设置 CSP、
`nosniff` 和禁止引用来源等响应头。

## 许可

MIT。外部输入、地图和模型仍受各自许可约束。
