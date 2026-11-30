@echo off
chcp 65001 >nul
setlocal EnableExtensions

set "EXT_ID=%~1"
set "MODEL=%~2"
if "%MODEL%"=="" set "MODEL=qwen2.5vl:3b"
set "DEVICE=%~3"
if "%DEVICE%"=="" set "DEVICE=NPU"

set "OV_ROOT=%LocalAppData%\NanoCU-OpenVINO"
set "VENV_DIR=%OV_ROOT%\venv"
set "SERVER_PY=%OV_ROOT%\openvino-vlm-server.py"
set "HOST_PY=%OV_ROOT%\openvino-native-host.py"
set "HOST_BAT=%OV_ROOT%\openvino-native-host.bat"
set "HOST_MANIFEST=%OV_ROOT%\com.nanocu.openvino_host.json"

if "%EXT_ID%"=="" (
  echo ============================================================
  echo  Chrome Native Messaging Host Registration
  echo ============================================================
  echo  chrome://extensions で拡張機能 ID (32文字) を確認して入力してください。
  set /p EXT_ID="Extension ID: "
)
if "%EXT_ID%"=="" (
  echo [ERROR] Extension ID is required.
  pause
  exit /b 1
)

if not exist "%OV_ROOT%" mkdir "%OV_ROOT%"
copy /Y "%~dp0openvino-vlm-server.py" "%SERVER_PY%" >nul
copy /Y "%~dp0openvino-native-host.py" "%HOST_PY%" >nul

if not exist "%VENV_DIR%\Scripts\python.exe" (
  echo [1/4] Creating local Python virtual environment...
  where uv >nul 2>&1
  if not errorlevel 1 (
    uv venv "%VENV_DIR%" --python 3.12
  ) else (
    python -m venv "%VENV_DIR%"
  )
)

echo [2/4] Checking/Installing OpenVINO GenAI packages...
"%VENV_DIR%\Scripts\python.exe" -c "import openvino_genai, PIL, huggingface_hub" >nul 2>&1
if errorlevel 1 (
  where uv >nul 2>&1
  if not errorlevel 1 (
    uv pip install --python "%VENV_DIR%\Scripts\python.exe" --upgrade openvino openvino-genai pillow huggingface_hub
  ) else (
    "%VENV_DIR%\Scripts\python.exe" -m pip install --upgrade pip openvino openvino-genai pillow huggingface_hub
  )
)

echo [3/4] Registering Chrome Native Messaging Host (HKCU - No Admin Required)...
(
  echo @echo off
  echo "%%~dp0venv\Scripts\python.exe" -u "%%~dp0openvino-native-host.py" %%*
) > "%HOST_BAT%"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$obj = @{ name = 'com.nanocu.openvino_host'; description = 'Gemini Nano Computer Use - Local OpenVINO NPU/iGPU Launcher'; path = '%HOST_BAT%'; type = 'stdio'; allowed_origins = @('chrome-extension://%EXT_ID%/') } | ConvertTo-Json -Depth 4; [IO.File]::WriteAllText('%HOST_MANIFEST%', $obj, [Text.UTF8Encoding]::new($false))"
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.nanocu.openvino_host" /ve /t REG_SZ /d "%HOST_MANIFEST%" /f >nul

echo [4/4] Starting OpenVINO (%DEVICE% / %MODEL%) in background...
"%VENV_DIR%\Scripts\python.exe" "%HOST_PY%" --start-detached --restart --port 11435 --device %DEVICE% --model %MODEL%
echo.
echo Registration & background launch complete! You can now start/stop OpenVINO with 1 click inside Chrome.
pause
