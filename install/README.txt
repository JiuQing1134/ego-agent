ego CLI 安装包说明
====================

方式一：运行安装向导（推荐）
  双击 ego-cli-setup-0.1.0.exe，按提示安装。
  默认安装到 %LOCALAPPDATA%\Programs\ego\bin，并自动加入用户 PATH。

方式二：绿色版目录（本压缩包）
  双击 install-cli.cmd（或右键 PowerShell 运行 install-cli.ps1）。
  卸载：双击 uninstall-cli.cmd。

安装后重新打开一个终端，验证：
  ego --version
  ego doctor --ping
  ego "给我解释这个项目"
  ego                # 交互终端下进入 chat 多轮会话

首次使用需要配置 DeepSeek API Key（任选其一）：
  1. 环境变量：setx DEEPSEEK_API_KEY sk-xxxx
  2. 配置文件 %USERPROFILE%\.ego\config.json：
     { "apiKey": "sk-xxxx", "model": "deepseek-flash", "baseURL": "https://api.deepseek.com/v1" }

如果在桌面客户端里已经配置过 Key，也可以用客户端「设置 → 安装 ego 命令」来安装 CLI。
