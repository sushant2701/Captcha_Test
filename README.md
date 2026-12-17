# visionflow-qa

Local VLM (Ollama) + OpenCV browser QA middleware.

## 1. Prerequisites on Any New PC
1. **Python 3.10+** installed.
2. **Ollama** installed and running (`ollama serve`), with `gemma4:12b`:
   ```powershell
   ollama list
   # If gemma4:12b is missing, pull it (VisionBrowserMiddleware also auto-pulls it if missing):
   ollama pull gemma4:12b