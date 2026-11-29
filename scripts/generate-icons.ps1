<#
.SYNOPSIS
    Gera e otimiza os icones PNG do PWA Sacole Facil e o banner do cardapio.
.DESCRIPTION
    Utiliza System.Drawing (.NET) nativo do Windows com HighQualityBicubic e SmoothingMode.HighQuality.
    Quando -SourceIconPath e/ou -SourceBannerPath sao informados, processa as artes geradas
    garantindo zona segura de 72% nos icones maskable (fundo solido #1D4ED8) e largura maxima
    de 720px para assets/banner-cardapio.png. Sem argumentos de origem, gera o fallback vetorial V2.0.
#>

param(
    [string]$OutputDir = (Join-Path $PSScriptRoot "..\icons"),
    [string]$AssetsDir = (Join-Path $PSScriptRoot "..\assets"),
    [string]$SourceIconPath = "",
    [string]$SourceBannerPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

if (-not (Test-Path $OutputDir)) {
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}
if (-not (Test-Path $AssetsDir)) {
    New-Item -ItemType Directory -Path $AssetsDir -Force | Out-Null
}

function Set-HighQualityGraphics {
    param([System.Drawing.Graphics]$Graphics)
    $Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $Graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
}

function New-RoundedRectPath {
    param(
        [float]$X,
        [float]$Y,
        [float]$Width,
        [float]$Height,
        [float]$Radius
    )
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = [float]($Radius * 2.0)
    if ($d -gt $Width) { $d = [float]$Width }
    if ($d -gt $Height) { $d = [float]$Height }
    if ($d -le 0.0) {
        $rect = New-Object System.Drawing.RectangleF($X, $Y, $Width, $Height)
        $path.AddRectangle($rect)
        return $path
    }
    $path.AddArc($X, $Y, $d, $d, [float]180, [float]90)
    $path.AddArc([float]($X + $Width - $d), $Y, $d, $d, [float]270, [float]90)
    $path.AddArc([float]($X + $Width - $d), [float]($Y + $Height - $d), $d, $d, [float]0, [float]90)
    $path.AddArc($X, [float]($Y + $Height - $d), $d, $d, [float]90, [float]90)
    $path.CloseFigure()
    return $path
}

function Draw-SacoleUnit {
    param(
        [System.Drawing.Graphics]$Graphics,
        [float]$CenterX,
        [float]$CenterY,
        [float]$AngleDeg,
        [float]$Scale,
        [System.Drawing.Color]$FillColor,
        [System.Drawing.Color]$TipColor,
        [System.Drawing.Color]$KnotColor
    )
    $state = $Graphics.Save()
    try {
        $Graphics.TranslateTransform($CenterX, $CenterY)
        $Graphics.RotateTransform($AngleDeg)

        $u = $Scale
        $white = [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
        $shine = [System.Drawing.Color]::FromArgb(115, 255, 255, 255)

        $tipPoints = @(
            (New-Object System.Drawing.PointF([float](-0.11 * $u), [float](-0.44 * $u))),
            (New-Object System.Drawing.PointF([float](0.11 * $u), [float](-0.44 * $u))),
            (New-Object System.Drawing.PointF([float](0.045 * $u), [float](-0.31 * $u))),
            (New-Object System.Drawing.PointF([float](-0.045 * $u), [float](-0.31 * $u)))
        )

        $tipBrush = New-Object System.Drawing.SolidBrush($TipColor)
        $whiteBrush = New-Object System.Drawing.SolidBrush($white)
        $fillBrush = New-Object System.Drawing.SolidBrush($FillColor)
        $shineBrush = New-Object System.Drawing.SolidBrush($shine)
        $knotBrush = New-Object System.Drawing.SolidBrush($KnotColor)

        try {
            $Graphics.FillPolygon($tipBrush, $tipPoints)

            $bodyW = [float](0.34 * $u)
            $bodyH = [float](0.68 * $u)
            $bodyX = [float](-$bodyW / 2.0)
            $bodyY = [float](-0.27 * $u)
            $bodyPath = New-RoundedRectPath -X $bodyX -Y $bodyY -Width $bodyW -Height $bodyH -Radius ([float](0.14 * $u))
            try {
                $Graphics.FillPath($whiteBrush, $bodyPath)
            } finally {
                $bodyPath.Dispose()
            }

            $innerPad = [float](0.038 * $u)
            $innerPath = New-RoundedRectPath `
                -X ([float]($bodyX + $innerPad)) `
                -Y ([float]($bodyY + 0.14 * $u)) `
                -Width ([float]($bodyW - 2.0 * $innerPad)) `
                -Height ([float]($bodyH - 0.14 * $u - $innerPad)) `
                -Radius ([float](0.105 * $u))
            try {
                $Graphics.FillPath($fillBrush, $innerPath)
            } finally {
                $innerPath.Dispose()
            }

            $shinePath = New-RoundedRectPath `
                -X ([float]($bodyX + 0.068 * $u)) `
                -Y ([float]($bodyY + 0.08 * $u)) `
                -Width ([float](0.045 * $u)) `
                -Height ([float]($bodyH - 0.16 * $u)) `
                -Radius ([float](0.022 * $u))
            try {
                $Graphics.FillPath($shineBrush, $shinePath)
            } finally {
                $shinePath.Dispose()
            }

            $knotW = [float](0.17 * $u)
            $knotH = [float](0.075 * $u)
            $knotPath = New-RoundedRectPath `
                -X ([float](-$knotW / 2.0)) `
                -Y ([float](-0.325 * $u)) `
                -Width $knotW `
                -Height $knotH `
                -Radius ([float](0.035 * $u))
            try {
                $Graphics.FillPath($knotBrush, $knotPath)
            } finally {
                $knotPath.Dispose()
            }
        } finally {
            $tipBrush.Dispose()
            $whiteBrush.Dispose()
            $fillBrush.Dispose()
            $shineBrush.Dispose()
            $knotBrush.Dispose()
        }
    } finally {
        $Graphics.Restore($state)
    }
}

function Export-IconFromSource {
    param(
        [System.Drawing.Image]$SourceImage,
        [int]$Size,
        [bool]$Maskable,
        [bool]$OpaqueSquare,
        [string]$FilePath
    )

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $imgAttr = New-Object System.Drawing.Imaging.ImageAttributes
    $imgAttr.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)

    try {
        Set-HighQualityGraphics -Graphics $g
        $cobalt = [System.Drawing.Color]::FromArgb(255, 29, 78, 216) # #1D4ED8

        $srcSide = [Math]::Min($SourceImage.Width, $SourceImage.Height)
        $srcX = [int][Math]::Floor(($SourceImage.Width - $srcSide) / 2.0)
        $srcY = [int][Math]::Floor(($SourceImage.Height - $srcSide) / 2.0)

        if ($Maskable) {
            # Fundo solido #1D4ED8 preenchendo 100% e arte centralizada na zona segura de 72%
            $g.Clear($cobalt)
            $safeSize = [int][Math]::Round($Size * 0.72)
            $offset = [int][Math]::Round(($Size - $safeSize) / 2.0)
            $destRect = New-Object System.Drawing.Rectangle($offset, $offset, $safeSize, $safeSize)
            $g.DrawImage($SourceImage, $destRect, $srcX, $srcY, $srcSide, $srcSide, [System.Drawing.GraphicsUnit]::Pixel, $imgAttr)
        } elseif ($OpaqueSquare) {
            # Apple Touch Icon: fundo opaco sem cantos transparentes
            $g.Clear($cobalt)
            $destRect = New-Object System.Drawing.Rectangle(0, 0, $Size, $Size)
            $g.DrawImage($SourceImage, $destRect, $srcX, $srcY, $srcSide, $srcSide, [System.Drawing.GraphicsUnit]::Pixel, $imgAttr)
        } else {
            $g.Clear([System.Drawing.Color]::Transparent)
            $pad = [float]($Size * 0.03)
            $clipPath = New-RoundedRectPath -X $pad -Y $pad -Width ([float]($Size - 2.0 * $pad)) -Height ([float]($Size - 2.0 * $pad)) -Radius ([float]($Size * 0.21))
            try {
                $g.SetClip($clipPath)
                $destRect = New-Object System.Drawing.Rectangle(0, 0, $Size, $Size)
                $g.DrawImage($SourceImage, $destRect, $srcX, $srcY, $srcSide, $srcSide, [System.Drawing.GraphicsUnit]::Pixel, $imgAttr)
                $g.ResetClip()
            } finally {
                $clipPath.Dispose()
            }
        }

        $bmp.Save($FilePath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $imgAttr.Dispose()
        $g.Dispose()
        $bmp.Dispose()
    }
}

function Draw-SacoleIconVectorFallback {
    param(
        [int]$Size,
        [bool]$Maskable,
        [bool]$OpaqueSquare,
        [string]$FilePath
    )

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)

    try {
        Set-HighQualityGraphics -Graphics $g

        $cobalt = [System.Drawing.Color]::FromArgb(255, 29, 78, 216)     # #1D4ED8
        $cobaltDark = [System.Drawing.Color]::FromArgb(255, 30, 64, 175) # #1E40AF
        $white = [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
        $mint = [System.Drawing.Color]::FromArgb(255, 52, 211, 153)      # #34D399
        $berry = [System.Drawing.Color]::FromArgb(255, 244, 63, 94)      # #F43F5E
        $passion = [System.Drawing.Color]::FromArgb(255, 251, 191, 36)   # #FBBF24
        $greenOk = [System.Drawing.Color]::FromArgb(255, 22, 163, 74)    # #16A34A

        $mintTip = [System.Drawing.Color]::FromArgb(255, 209, 250, 229)
        $berryTip = [System.Drawing.Color]::FromArgb(255, 252, 231, 243)
        $passionTip = [System.Drawing.Color]::FromArgb(255, 254, 243, 199)

        $g.Clear([System.Drawing.Color]::Transparent)

        $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
            (New-Object System.Drawing.PointF([float]0, [float]0)),
            (New-Object System.Drawing.PointF([float]$Size, [float]$Size)),
            $cobalt,
            $cobaltDark
        )
        $solidCobaltBrush = New-Object System.Drawing.SolidBrush($cobalt)
        $whiteBrush = New-Object System.Drawing.SolidBrush($white)

        try {
            if ($Maskable) {
                $g.FillRectangle($solidCobaltBrush, 0, 0, $Size, $Size)
                $safeFactor = 0.72
            } elseif ($OpaqueSquare) {
                $g.FillRectangle($bgBrush, 0, 0, $Size, $Size)
                $safeFactor = 0.86
            } else {
                $pad = [float]($Size * 0.04)
                $bgPath = New-RoundedRectPath -X $pad -Y $pad -Width ([float]($Size - 2.0 * $pad)) -Height ([float]($Size - 2.0 * $pad)) -Radius ([float]($Size * 0.22))
                try {
                    $g.FillPath($bgBrush, $bgPath)
                } finally {
                    $bgPath.Dispose()
                }
                $safeFactor = 0.84
            }

            $u = [float]($Size * $safeFactor)
            $cx = [float]($Size / 2.0)
            $cy = [float]($Size / 2.0 + 0.02 * $u)

            # Trio de sacoles gourmet artesanais centralizados (morango, maracuja e menta)
            Draw-SacoleUnit -Graphics $g -CenterX ([float]($cx - 0.18 * $u)) -CenterY ([float]($cy + 0.03 * $u)) -AngleDeg ([float]-16) -Scale ([float](0.64 * $u)) -FillColor $berry -TipColor $berryTip -KnotColor $passion
            Draw-SacoleUnit -Graphics $g -CenterX ([float]($cx + 0.18 * $u)) -CenterY ([float]($cy + 0.03 * $u)) -AngleDeg ([float]16) -Scale ([float](0.64 * $u)) -FillColor $passion -TipColor $passionTip -KnotColor $berry
            Draw-SacoleUnit -Graphics $g -CenterX $cx -CenterY ([float]($cy - 0.02 * $u)) -AngleDeg ([float]0) -Scale ([float](0.74 * $u)) -FillColor $mint -TipColor $mintTip -KnotColor $cobalt

            # Selo discreto de confirmacao dentro da zona segura
            $badgeR = [float]($u * 0.135)
            $badgeCx = [float]($cx + 0.25 * $u)
            $badgeCy = [float]($cy + 0.24 * $u)
            $g.FillEllipse($whiteBrush, [float]($badgeCx - $badgeR), [float]($badgeCy - $badgeR), [float](2.0 * $badgeR), [float](2.0 * $badgeR))

            $checkPen = New-Object System.Drawing.Pen($greenOk, [float]([Math]::Max(2.4, $u * 0.042)))
            $checkPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
            $checkPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
            $checkPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
            try {
                $p1 = New-Object System.Drawing.PointF([float]($badgeCx - 0.40 * $badgeR), [float]($badgeCy + 0.03 * $badgeR))
                $p2 = New-Object System.Drawing.PointF([float]($badgeCx - 0.08 * $badgeR), [float]($badgeCy + 0.34 * $badgeR))
                $p3 = New-Object System.Drawing.PointF([float]($badgeCx + 0.42 * $badgeR), [float]($badgeCy - 0.28 * $badgeR))
                $g.DrawLines($checkPen, @($p1, $p2, $p3))
            } finally {
                $checkPen.Dispose()
            }
        } finally {
            $whiteBrush.Dispose()
            $solidCobaltBrush.Dispose()
            $bgBrush.Dispose()
        }

        $bmp.Save($FilePath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $g.Dispose()
        $bmp.Dispose()
    }
}

function Export-BannerFromSource {
    param(
        [string]$SourcePath,
        [string]$TargetPath,
        [int]$MaxWidth = 720
    )

    $srcImg = [System.Drawing.Image]::FromFile($SourcePath)
    try {
        $targetWidth = [Math]::Min($MaxWidth, $srcImg.Width)
        $targetHeight = [int][Math]::Round(($srcImg.Height / [double]$srcImg.Width) * $targetWidth)
        if ($targetHeight -lt 1) { $targetHeight = 1 }

        $bmp = New-Object System.Drawing.Bitmap($targetWidth, $targetHeight, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $imgAttr = New-Object System.Drawing.Imaging.ImageAttributes
        $imgAttr.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)

        try {
            Set-HighQualityGraphics -Graphics $g
            $g.Clear([System.Drawing.Color]::FromArgb(255, 246, 248, 250))
            $destRect = New-Object System.Drawing.Rectangle(0, 0, $targetWidth, $targetHeight)
            $g.DrawImage($srcImg, $destRect, 0, 0, $srcImg.Width, $srcImg.Height, [System.Drawing.GraphicsUnit]::Pixel, $imgAttr)
            $bmp.Save($TargetPath, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $imgAttr.Dispose()
            $g.Dispose()
            $bmp.Dispose()
        }
    } finally {
        $srcImg.Dispose()
    }
}

function Draw-BannerVectorFallback {
    param(
        [string]$TargetPath,
        [int]$Width = 720,
        [int]$Height = 220
    )

    $bmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        Set-HighQualityGraphics -Graphics $g
        $bgTop = [System.Drawing.Color]::FromArgb(255, 239, 246, 255)    # #EFF6FF
        $bgBottom = [System.Drawing.Color]::FromArgb(255, 219, 234, 254) # #DBEAFE
        $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
            (New-Object System.Drawing.PointF([float]0, [float]0)),
            (New-Object System.Drawing.PointF([float]0, [float]$Height)),
            $bgTop,
            $bgBottom
        )
        $g.FillRectangle($bgBrush, 0, 0, $Width, $Height)
        $bgBrush.Dispose()

        $mint = [System.Drawing.Color]::FromArgb(255, 52, 211, 153)
        $berry = [System.Drawing.Color]::FromArgb(255, 244, 63, 94)
        $passion = [System.Drawing.Color]::FromArgb(255, 251, 191, 36)
        $grape = [System.Drawing.Color]::FromArgb(255, 139, 92, 246)
        $cobalt = [System.Drawing.Color]::FromArgb(255, 29, 78, 216)

        Draw-SacoleUnit -Graphics $g -CenterX ([float]130) -CenterY ([float]114) -AngleDeg ([float]-14) -Scale ([float]160) -FillColor $berry -TipColor ([System.Drawing.Color]::White) -KnotColor $passion
        Draw-SacoleUnit -Graphics $g -CenterX ([float]245) -CenterY ([float]110) -AngleDeg ([float]6) -Scale ([float]168) -FillColor $mint -TipColor ([System.Drawing.Color]::White) -KnotColor $cobalt
        Draw-SacoleUnit -Graphics $g -CenterX ([float]475) -CenterY ([float]110) -AngleDeg ([float]-6) -Scale ([float]168) -FillColor $passion -TipColor ([System.Drawing.Color]::White) -KnotColor $berry
        Draw-SacoleUnit -Graphics $g -CenterX ([float]590) -CenterY ([float]114) -AngleDeg ([float]14) -Scale ([float]160) -FillColor $grape -TipColor ([System.Drawing.Color]::White) -KnotColor $mint

        $bmp.Save($TargetPath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $g.Dispose()
        $bmp.Dispose()
    }
}

$iconTargets = @(
    @{ Name = "icon-192.png"; Size = 192; Maskable = $false; OpaqueSquare = $false },
    @{ Name = "icon-512.png"; Size = 512; Maskable = $false; OpaqueSquare = $false },
    @{ Name = "apple-touch-icon.png"; Size = 180; Maskable = $false; OpaqueSquare = $true },
    @{ Name = "icon-192-maskable.png"; Size = 192; Maskable = $true; OpaqueSquare = $false },
    @{ Name = "icon-512-maskable.png"; Size = 512; Maskable = $true; OpaqueSquare = $false }
)

if ($SourceIconPath -and (Test-Path $SourceIconPath)) {
    $srcIcon = [System.Drawing.Image]::FromFile($SourceIconPath)
    try {
        foreach ($target in $iconTargets) {
            Export-IconFromSource `
                -SourceImage $srcIcon `
                -Size $target.Size `
                -Maskable $target.Maskable `
                -OpaqueSquare $target.OpaqueSquare `
                -FilePath (Join-Path $OutputDir $target.Name)
        }
    } finally {
        $srcIcon.Dispose()
    }
} else {
    foreach ($target in $iconTargets) {
        Draw-SacoleIconVectorFallback `
            -Size $target.Size `
            -Maskable $target.Maskable `
            -OpaqueSquare $target.OpaqueSquare `
            -FilePath (Join-Path $OutputDir $target.Name)
    }
}

$bannerTarget = Join-Path $AssetsDir "banner-cardapio.png"
if ($SourceBannerPath -and (Test-Path $SourceBannerPath)) {
    Export-BannerFromSource -SourcePath $SourceBannerPath -TargetPath $bannerTarget -MaxWidth 720
} elseif (-not (Test-Path $bannerTarget)) {
    Draw-BannerVectorFallback -TargetPath $bannerTarget -Width 720 -Height 220
}

Write-Output "=== Verificacao de PNGs gerados ==="
foreach ($dir in @($OutputDir, $AssetsDir)) {
    Get-ChildItem $dir -Filter "*.png" | Sort-Object Name | ForEach-Object {
        $img = [System.Drawing.Image]::FromFile($_.FullName)
        try {
            [PSCustomObject]@{
                Arquivo   = $_.Name
                Pasta     = Split-Path $dir -Leaf
                Dimensoes = "$($img.Width)x$($img.Height)"
                Bytes     = $_.Length
                KB        = [Math]::Round($_.Length / 1024.0, 2)
            }
        } finally {
            $img.Dispose()
        }
    }
}
