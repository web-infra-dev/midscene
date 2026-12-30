# E2E 本地页面

[English](README.md)

测试会在本机回环地址的空闲端口启动 HTTP 服务，结束后自动关闭。页面和资源放在 `site/` 下。Playwright 使用 `registerSite(test)`，Rstest 使用 `useSite()`，在初始化或测试中调用返回的函数获取页面地址。AI 步骤仍会调用配置的模型。

Android 默认使用 ADB 反向端口转发，模拟器工作流可通过 `MIDSCENE_ANDROID_TODO_URL` 指定页面。HarmonyOS 使用 HDC 反向端口转发。iOS 模拟器可以直接访问宿主机回环地址。使用 iOS 真机、远程 Bridge 浏览器或未开启转发的 HarmonyOS 设备时，将 `MIDSCENE_FIXTURE_HOST` 设为设备可访问的宿主机 IPv4 地址，服务运行期间会在该网卡上开放页面。

单独运行包含 `MIDSCENE_FIXTURE_URL` 的 YAML 时，在仓库根目录执行 `node scripts/e2e/site-server.js`，把输出的 export 命令复制到运行 CLI 的终端，保留地址末尾的斜杠。真机需使用设备可访问的宿主机地址。完成后用 Ctrl+C 关闭服务。
