# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_submodules, collect_data_files

hiddenimports = []
hiddenimports += collect_submodules("desktop_agent")
hiddenimports += collect_submodules("uvicorn")
hiddenimports += collect_submodules("playwright")
hiddenimports += collect_submodules("pynput")
hiddenimports += collect_submodules("pycaw")
hiddenimports += [
    "anyio",
    "click",
    "h11",
    "fastapi",
    "starlette",
    "pydantic",
    "greenlet",
    "pyee",
    "mss",
    "pyautogui",
    "pygetwindow",
    "pyperclip",
    "uiautomation",
    "psutil",
    "comtypes",
    "comtypes.stream",
    "win32api",
    "win32con",
    "win32gui",
    "win32process",
    "win32timezone",
    "pythoncom",
    "pywintypes",
    "PIL",
    "PIL.Image",
    "PIL.ImageGrab",
    "pytesseract",
    "send2trash",
]

datas = []
try:
    # Bundle playwright's Node driver (tiny ~20MB CLI; browser binaries live in %LOCALAPPDATA%\ms-playwright or Chrome)
    datas += collect_data_files("playwright")
except Exception:
    pass

a = Analysis(
    ["run_agent.py"],
    pathex=["."],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "PyQt5",
        "PyQt6",
        "PySide2",
        "PySide6",
        "matplotlib",
        "IPython",
        "notebook",
        "torch",
        "torchvision",
        "torchaudio",
        "tensorflow",
        "transformers",
        "onnxruntime",
        "numba",
        "llvmlite",
        "sympy",
        "scipy",
        "pandas",
        "sklearn",
        "scikit-learn",
    ],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="myraa-agent",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="myraa-agent",
)
