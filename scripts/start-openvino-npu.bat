@echo off
chcp 65001 >nul
setlocal EnableExtensions
set "MODEL=%~1"
if "%MODEL%"=="" set "MODEL=qwen2.5vl:3b"
set "DEVICE=%~2"
if "%DEVICE%"=="" set "DEVICE=NPU"

set "OV_ROOT=%LocalAppData%\NanoCU-OpenVINO"
set "VENV_DIR=%OV_ROOT%\venv"
set "SERVER_PY=%~dp0openvino-vlm-server.py"

title Gemini Nano Computer Use - OpenVINO %DEVICE% Runtime (%MODEL%)
echo ============================================================
echo  OpenVINO GenAI Local VLM Server (No External GPU Fallback)
echo  Target Device: %DEVICE%
echo  Target Model : %MODEL%
echo ============================================================
echo.

if not exist "%OV_ROOT%" mkdir "%OV_ROOT%"

if not exist "%VENV_DIR%\Scripts\python.exe" (
  echo [1/3] Creating local Python venv in %VENV_DIR%...
  where uv >nul 2>&1
  if not errorlevel 1 (
    uv venv "%VENV_DIR%" --python 3.12
  ) else (
    python -m venv "%VENV_DIR%"
  )
)

echo [2/3] Installing OpenVINO GenAI dependencies (no admin required)...
where uv >nul 2>&1
if not errorlevel 1 (
  uv pip install --python "%VENV_DIR%\Scripts\python.exe" --upgrade openvino openvino-genai pillow huggingface_hub
) else (
  "%VENV_DIR%\Scripts\python.exe" -m pip install --upgrade pip openvino openvino-genai pillow huggingface_hub
)

if "%MODEL%"=="qwen2.5vl:7b" (
  set "HF_REPO=OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov"
  set "MODEL_DIR=%OV_ROOT%\models\qwen2.5vl_7b"
) else (
  set "HF_REPO=llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu"
  set "MODEL_DIR=%OV_ROOT%\models\qwen2.5vl_3b"
)

if not exist "%MODEL_DIR%\openvino_language_model.xml" (
  echo Downloading NPU-optimized OpenVINO model (%HF_REPO%)...
  "%VENV_DIR%\Scripts\python.exe" -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='%HF_REPO%', local_dir=r'%MODEL_DIR%')"
)

echo [3/3] Starting OpenVINO server on http://127.0.0.1:11435 (device=%DEVICE%)...
"%VENV_DIR%\Scripts\python.exe" "%SERVER_PY%" --port 11435 --device %DEVICE%
pause
