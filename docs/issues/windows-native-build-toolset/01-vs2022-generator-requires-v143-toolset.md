# 01: Windows 原生构建写死 VS 2022 生成器，只装了 VS 18 的机器跑不了桌面 E2E

Status: needs-triage

**Parent:** 无。运行 [agent-guardrails 票 04](../agent-guardrails/04-settings-ui-acceptance.md) 时发现，与该功能的代码无关。

**现象（2026-12-10，已确认）**：本机只安装了 Visual Studio 18 Community（MSBuild 18.10.1，MSVC 14.51，x64 平台工具集只有 `v145`）。WDIO `onPrepare` 在 Windows 上必须先完成的两个原生构建都失败，所有桌面 E2E 在进入用例前中止：

- `scripts/build-windows-runtime-host.mjs --if-windows --ensure`
- `packages/desktop/scripts/build-windows-preinstalled-entry-shim.mjs --ensure`

CMake 在 `project()` 处报 `error MSB8020: 无法找到 Visual Studio 2022 的生成工具(平台工具集 = "v143")`。设置环境变量 `CMAKE_GENERATOR_TOOLSET=v145` 无效，因为命令行已经带了 `-G`。

**根因**：两个脚本的 CMake 参数都写死 `-G "Visual Studio 17 2022"` 且不带 `-T`，默认平台工具集是 v143。vswhere 查不到带 `Microsoft.VisualStudio.Component.VC.v143.x64.x64` 的安装。

**本次绕过（没有改仓库文件）**：用仓库同一份 CMake 配置手工构建，只多加 `-T v145`，再按脚本格式写 `build.json`，让官方 `--ensure` / `--check` 通过。

- 入口 shim：`cmake -S packages/desktop/native/windows-preinstalled-entry-shim -B <build> -G "Visual Studio 17 2022" -A x64 -T v145 -DZCODE_SHIM_OUTPUT_DIR=<out>`，再 `cmake --build <build> --config Release`。`zcode-preinstalled-entry-shim.exe` 与 `{ version: 1, arch, source, binary }` 写入 `packages/desktop/bundled-tools/win32-x64/preinstalled-entry-shim/`。
- runtime host：`cmake -S scripts/windows-runtime-host -B <build> -G "Visual Studio 17 2022" -A x64 -T v145 -DCMAKE_BUILD_TYPE=Release`，再 `cmake --build <build> --config Release --target zcode-runtime-host zcode-installer-process-helper`。两个 exe 与 `{ source, binary, installerProcessHelper }` 写入 `packages/desktop/bundled-tools/win32-x64/runtime-host/`。
- 摘要算法与两个脚本一致（源码文件顺序拼接后取 sha256）。v145 产物只用于本次 E2E，跑完已删除，不进入提交与打包。

**可选修复方向（未实施，待定）**：让两个脚本接受平台工具集参数（环境变量或命令行参数，透传为 CMake `-T`），或按 vswhere 探测已安装的 VS 版本选择生成器。默认保持 VS 2022 / v143，不影响现有 CI。

**影响范围**：这类机器上 Windows 原生桌面 E2E 无法启动。其他调用这两个脚本的流程（如正式打包）没有核实。
