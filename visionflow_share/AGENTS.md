# VisionFlow Automatic Integration Rules

When asked to read or follow this file, execute these steps automatically without asking for extra instructions:

1. **Do NOT modify anything inside `visionflow_share/visionflow/`.**
2. **Prevent package shadowing:** Check if `visionflow-qa` is globally installed (`python -m pip show visionflow-qa`). If found, uninstall it (`python -m pip uninstall visionflow-qa -y`) so Python uses the local `visionflow_share/` folder.
3. **Install dependencies:** Run `python -m pip install -r visionflow_share/requirements.txt` and `python -m playwright install chromium` if not already installed.
4. **Create a runner script (`run.py`)** in the project root (do not overwrite existing `app.py` or `main.py`). Insert `visionflow_share` onto `sys.path` before importing `run_with_visionflow`:
   ```python
   import sys
   from pathlib import Path

   sys.path.insert(0, str(Path(__file__).resolve().parent / "visionflow_share"))

   from main import run_with_visionflow

   if __name__ == "__main__":
       run_with_visionflow()