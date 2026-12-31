@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%PLENUM_HOOK_EXE%" "%~dp0hook.cjs" %1
