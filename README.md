# dsh-status-beacon

让桌面机器人跟着 **DeepSeek Harness（DSH）** 的工作状态动起来。

这是一个 **DSH 插件**：装一次，之后 DSH 启动就自动把当前状态用 UDP 广播给机器人。
机器人上电、连上 Wi-Fi 就能用，不需要桥接器、不需要任务计划、不需要装 Node、不需要开入站端口。

> 机器人端需要刷一份 Tiny Engineer 固件补丁，见 [firmware/README.md](firmware/README.md)。

> English: a DeepSeek Harness plugin that broadcasts agent status over UDP so a
> Tiny Engineer desk robot can act it out. Install once with install.ps1, restart
> DSH, power on the robot. The full guide below is in Chinese.

**三步速览：** 下载 Release → 解压 → 运行 install.ps1 → 重启 DSH → 机器人上电。

---

## 它能做什么

| DSH 在做什么 | 机器人 |
| --- | --- |
| 你发了新提示词 | reading（先点个头） |
| 模型在想 | thinking |
| 读文件 / 搜索 / 抓网页 | reading |
| 写文件 / 跑命令 / 跑代码 | typing |
| 等你确认权限 / 等你回答问题 | attention |
| 工具报错 | error |
| 一个回合结束 | ring（响铃） |
| 闲置超过 10 分钟 | sleep |

插件每秒向局域网广播一条：

    {"service":"dsh-status","version":1,"state":"busy","anim":"typing",
     "detail":"run_code","name":"YOUR-PC","source":"dsh-plugin"}

机器人监听 UDP 8766，收到 anim 就调用固件里的 apiSetAnimation()。
广播是 PC → 机器人（出站），所以 Windows 防火墙不会拦，也不需要管理员权限。

---

## 你需要什么

- Windows 10/11
- 已安装 **DeepSeek Harness 桌面版**，并且至少启动过一次（这样才会生成 profile）
- 一台刷好 Tiny Engineer 固件补丁的桌面机器人（见 [firmware/README.md](firmware/README.md)）
- 机器人和 PC 在同一个 Wi-Fi / 局域网（ESP32-C3 只支持 2.4G）

---

## 下载

推荐用 **Releases**：

1. 打开 <https://github.com/Jake-Ranch/dsh-status-beacon/releases/latest>
2. 下载 dsh-status-beacon-v0.1.0.zip
3. 解压到一个普通目录，例如 C:\dsh-status-beacon

也可以：

- 点页面右上角 **Code → Download ZIP**，下载后解压
- 或者用 git：

    git clone https://github.com/Jake-Ranch/dsh-status-beacon.git

**注意：**

- 一定要先解压，不要在压缩包里直接运行脚本。
- 解压后目录里应该能看到 install.ps1、index.mjs、lib、firmware 这些文件。
- 不要只下载单个 index.mjs；缺了 lib 或 package.json 都不能用。

---

## 安装（一次性）

### 第 1 步：打开 PowerShell

在解压出来的文件夹里，空白处按住 Shift + 鼠标右键，选择
"在此处打开 PowerShell 窗口" 或 "在终端中打开"。

如果你的 Windows 没有这个菜单，也可以：

1. 按 Win + R，输入 powershell，回车
2. 输入（把路径换成你的）：

    cd "C:\dsh-status-beacon"

### 第 2 步：运行安装脚本

    powershell -ExecutionPolicy Bypass -File .\install.ps1

看到这些输出就是成功：

    copied plugin -> C:\Users\<你>\.dsh\profiles\desktop\node_modules\dsh-status-beacon
    added to dsh.profile.bundles: dsh-status-beacon

脚本只做两件事：

1. 把插件文件复制到 DSH 的 profile 目录
2. 把 dsh-status-beacon 加进 profile 的 package.json（原文件备份为 package.json.bak-beacon）

不需要管理员权限，不联网。

### 第 3 步：完全退出并重启 DSH

插件只在 DSH 启动时加载。

- 关闭 DSH 窗口还不够；如果它缩到托盘，右键托盘图标选择退出/Quit。
- 然后重新打开 DSH。

### 第 4 步：验证广播

在同一个文件夹里运行：

    powershell -ExecutionPolicy Bypass -File .\listen.ps1

应该每秒看到一条：

    [18:30:01] 192.168.1.10  {"service":"dsh-status","version":1,"state":"busy",
    "anim":"typing","detail":"run_code","name":"YOUR-PC","source":"dsh-plugin"}

看到 source 是 dsh-plugin，说明插件已经跑起来了。
按 Ctrl + C 停止监听。

### 第 5 步：机器人上电

机器人第一次上电会开 TinyEngineer-XXXX 热点：

1. 手机连这个热点，配置页会自动弹出
2. 选你家 2.4G Wi-Fi，输入密码
3. 保存，机器人重启进入正常模式

之后机器人上电 -> 连 Wi-Fi -> 听广播 -> 表演。PC 换 IP 也不影响。

---

## 卸载

    powershell -ExecutionPolicy Bypass -File .\uninstall.ps1

然后重启 DSH。

---

## 常见问题

### 运行 install.ps1 提示"禁止运行脚本"

用这条命令绕过（只对本次进程生效）：

    powershell -ExecutionPolicy Bypass -File .\install.ps1

不要直接双击 install.ps1，双击可能会用记事本打开，或者窗口一闪就关。

### 提示 DSH profile not found

说明 DSH 还没启动过，或者装的是别的 profile。

1. 先正常打开一次 DSH，再运行安装脚本
2. 如果你用的是 dsh web 而不是桌面版，指定 profile：

    powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileDir "$env:USERPROFILE\.dsh\profiles\web"

### listen.ps1 收不到广播

按顺序排查：

1. DSH 是否已经完全重启（托盘退出再打开）
2. 插件是否在 profile 里：

    Get-Content "$env:USERPROFILE\.dsh\profiles\desktop\package.json" | Select-String dsh-status-beacon

3. 8766 是否被别的程序占用：

    netstat -ano | findstr :8766

4. 如果 listen.ps1 报端口占用，先关掉占用 8766 的程序，或换端口（插件和机器人要一致）
5. 看 DSH 的日志里有没有 dsh-status-beacon 的加载错误

### 机器人没反应

1. 机器人刷了固件补丁吗？见 [firmware/README.md](firmware/README.md)
2. 机器人和 PC 是否在同一个 2.4G Wi-Fi？
3. 路由器是否开了"客户端隔离 / AP 隔离"？开了的话广播到不了机器人
4. 用 USB 串口看机器人日志（115200），收到广播后会打印：

    [dsh] bridge at http://192.168.x.x:8765/status

5. 如果 AP 隔离关不掉，可以用固定 IP 兜底，见 firmware/README.md

### 同时装了旧的桥接器

如果你之前按另一个教程装过 bridge\dsh-status.mjs 或登录自启任务，
它和插件会各发一份广播（内容一样，机器人不受影响）。
想只留插件，停止并删除那个自启任务即可。

### DSH 升级后不广播了

DSH 升级可能重置 profile。重新运行一次 install.ps1，再重启 DSH。

### 安全吗

- 安装脚本不联网、不需要管理员、只写 DSH profile
- 插件只读 .dsh/sessions，不改 DSH 的任何文件
- 广播只包含状态、动画名、工具名、PC 主机名；不包含你的提示词或对话正文
- 广播只在局域网内，不经过外网
- 不监听任何入站端口

脚本都是纯文本，装之前可以用记事本打开看。

---

## 它怎么工作

    DSH 会话日志
      -> 插件里的状态机（读 .dsh/sessions）
      -> UDP 8766 每秒广播 {state, anim}
      -> 机器人监听，调 apiSetAnimation()
      -> 舵机/OLED/喇叭按现有固件表演

没有改 DSH 的代码；插件是 DSH 官方插件机制加载的。
没有 PC 端的独立进程；插件随 DSH 启动、随 DSH 退出。

---

## 手动安装（进阶 / macOS / Linux）

Windows 用户不需要看这段。

1. 找到 DSH profile，例如 ~/.dsh/profiles/desktop
2. 创建目录 node_modules/dsh-status-beacon，把 index.mjs、package.json、
   cordis.patch.yml、lib/ 复制进去
3. 编辑 profile 的 package.json，在 dsh.profile.bundles 数组里加一项：

    "dsh-status-beacon"

4. 重启 DSH
5. 用任意 UDP 工具监听 8766 验证，例如：

    nc -u -l 8766

---

## 兼容性

- DSH 桌面版 0.1.x，会话格式 v4（session.v4.jsonl.zstd）
- 插件跑在 DSH 自带的 Node v24 上，不依赖系统 Node
- Windows 10/11 的安装脚本；macOS/Linux 用上面的手动安装
- 机器人端：Tiny Engineer（ESP32-C3-Zero + SSD1306 + PCA9685）

DSH 的会话日志格式如果大改，插件需要跟着更新。
遇到问题请开 issue，附上 DSH 版本、listen.ps1 输出和机器人串口日志。

---

## 目录

- index.mjs：插件入口，读会话日志 + UDP 广播
- package.json：DSH 插件包描述
- cordis.patch.yml：插件默认配置（端口、间隔）
- lib/：zstd 日志解析和状态机
- install.ps1 / uninstall.ps1：Windows 安装/卸载
- listen.ps1：不依赖 Node 的广播监听工具
- firmware/：Tiny Engineer 机器人固件补丁
- firmware/README.md：机器人端详细步骤

---

## 致谢

- DeepSeek Harness（DSH）插件机制
- Tiny Engineer 固件与硬件设计：<https://github.com/jamro/tiny-engineer>（固件 MIT，硬件 CERN-OHL-S）

## License

MIT，见 [LICENSE](LICENSE)。
