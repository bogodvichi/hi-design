@echo off
setlocal EnableExtensions DisableDelayedExpansion

rem Run from this script's directory so relative paths resolve correctly.
cd /d "%~dp0" || exit /b 40

rem Never inherit stale per-user HiMind settings.
set "HIMIND_BASE_URL="
set "HIMIND_SSO_SECRET="
set "HIMIND_SSO_ISSUER="
set "HIMIND_SSO_AUDIENCE="

for /f "usebackq tokens=1,* delims==" %%A in (`node -e "const f=require('./config/config.local.js');const c=typeof f==='function'?f({baseDir:process.cwd()}):f;const h=c.himind||{};if(h.baseUrl!=='http://himind.hikvision.com'||typeof h.ssoSecret!=='string'||h.ssoSecret.length<32)process.exit(41);console.log('HIMIND_BASE_URL='+h.baseUrl);console.log('HIMIND_SSO_SECRET='+h.ssoSecret);console.log('HIMIND_SSO_ISSUER='+(h.ssoIssuer||'hidesign-web'));console.log('HIMIND_SSO_AUDIENCE='+(h.ssoAudience||'himind'));"`) do set "%%A=%%B"

if not "%HIMIND_BASE_URL%"=="http://himind.hikvision.com" exit /b 42
if not defined HIMIND_SSO_SECRET exit /b 43

set "HIMIND_MCP_JWT_PRIVATE_KEY_FILE=config\himind-mcp-secrets\private.pem"
set "HIMIND_MCP_CA_FILE=config\himind-mcp-secrets\ca-bundle.pem"

if not exist "logs" mkdir "logs"
node -e "const fs=require('fs'),crypto=require('crypto');const record={timestamp:new Date().toISOString(),baseUrl:process.env.HIMIND_BASE_URL,secretLength:(process.env.HIMIND_SSO_SECRET||'').length,secretSha256:crypto.createHash('sha256').update(process.env.HIMIND_SSO_SECRET||'').digest('hex'),issuer:process.env.HIMIND_SSO_ISSUER,audience:process.env.HIMIND_SSO_AUDIENCE,launcher:'start-hidesign-web.cmd'};fs.writeFileSync('./logs/himind-startup-config.json',JSON.stringify(record,null,2));"
if errorlevel 1 exit /b 44

call npm run start
exit /b %errorlevel%
