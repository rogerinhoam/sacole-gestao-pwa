<#
.SYNOPSIS
    Servidor HTTP local leve em PowerShell para executar o PWA Sacole Facil e a suite de testes.
#>

param(
    [int]$Port = 4173,
    [string]$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$MimeTypes = @{
    ".html"        = "text/html; charset=utf-8"
    ".css"         = "text/css; charset=utf-8"
    ".js"          = "application/javascript; charset=utf-8"
    ".mjs"         = "application/javascript; charset=utf-8"
    ".json"        = "application/json; charset=utf-8"
    ".webmanifest" = "application/manifest+json; charset=utf-8"
    ".svg"         = "image/svg+xml"
    ".png"         = "image/png"
    ".ico"         = "image/x-icon"
    ".txt"         = "text/plain; charset=utf-8"
    ".md"          = "text/markdown; charset=utf-8"
}

$prefix = "http://localhost:$Port/"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Output "Servidor PWA Sacole Facil ativo em $prefix"
Write-Output "Diretorio raiz: $RootDir"
Write-Output "Pressione Ctrl+C para encerrar."

try {
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response

        try {
            $rawPath = $request.Url.AbsolutePath
            $relPath = [System.Uri]::UnescapeDataString($rawPath).TrimStart('/')
            if ([string]::IsNullOrWhiteSpace($relPath)) {
                $relPath = "index.html"
            }

            $relPathWin = $relPath -replace '/', '\'
            $candidate = [System.IO.Path]::GetFullPath((Join-Path $RootDir $relPathWin))
            $rootFull = [System.IO.Path]::GetFullPath($RootDir)

            if (-not $candidate.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                $response.StatusCode = 403
                $bytes = [System.Text.Encoding]::UTF8.GetBytes("Acesso negado")
                $response.OutputStream.Write($bytes, 0, $bytes.Length)
                continue
            }

            if (Test-Path $candidate -PathType Container) {
                $candidate = Join-Path $candidate "index.html"
            }

            if (-not (Test-Path $candidate -PathType Leaf)) {
                $response.StatusCode = 404
                $bytes = [System.Text.Encoding]::UTF8.GetBytes("Arquivo nao encontrado")
                $response.OutputStream.Write($bytes, 0, $bytes.Length)
                continue
            }

            $ext = [System.IO.Path]::GetExtension($candidate).ToLowerInvariant()
            $contentType = $MimeTypes[$ext]
            if (-not $contentType) {
                $contentType = "application/octet-stream"
            }

            $response.ContentType = $contentType
            if ($relPath -eq "sw.js") {
                $response.Headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
            } else {
                $response.Headers["Cache-Control"] = "no-cache"
            }

            $fileBytes = [System.IO.File]::ReadAllBytes($candidate)
            $response.ContentLength64 = $fileBytes.Length
            $response.OutputStream.Write($fileBytes, 0, $fileBytes.Length)
        } catch {
            $response.StatusCode = 500
        } finally {
            $response.OutputStream.Close()
        }
    }
} finally {
    $listener.Stop()
    $listener.Close()
}
