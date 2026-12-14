$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$work = Join-Path $root ('.cache/study99-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
Write-Host $work

function Invoke-StudyCommand([string]$program, [string[]]$arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program $arguments ($LASTEXITCODE)" }
}

function New-StudyProject([string]$name) {
    $path = Join-Path $work $name
    New-Item -ItemType Directory -Path $path | Out-Null
    foreach ($item in 'src','package.json','package-lock.json','tsconfig.json','frontis.config.mjs','code-pushup.config.mjs') {
        Copy-Item -Recurse -LiteralPath "$PSScriptRoot/project/$item" -Destination $path
    }
    Set-Location $path
    # Иначе git ls-files пропустит исходники внутри .cache основного репозитория.
    Invoke-StudyCommand git @('init','--quiet','-b','main')
    @('node_modules/', '.frontis/', '.code-pushup/') | Set-Content .gitignore -Encoding utf8NoBOM
    Invoke-StudyCommand npm @('ci','--no-audit','--no-fund')
}

Push-Location $root
try {
    git rev-parse HEAD
    node -v
    npm -v
    Invoke-StudyCommand npm @('run','build')
    Invoke-StudyCommand npm @('pack','--silent','--pack-destination',$work)
    $archive = (Get-ChildItem "$work/frontis-*.tgz").FullName
    New-StudyProject 'frontis'
    Invoke-StudyCommand npm @('install','--no-save','--no-audit','--no-fund',$archive)
    New-StudyProject 'pushup'
    Invoke-StudyCommand npm @('install','--no-save','--no-audit','--no-fund','@code-pushup/cli@0.126.4','@code-pushup/js-packages-plugin@0.126.4')
    New-StudyProject 'react18'
    Invoke-StudyCommand npm @('install','--no-save','--no-audit','--no-fund','react@18.3.1','react-dom@18.3.1','@types/react@18.3.12')
    Invoke-StudyCommand npm @('run','typecheck')
    New-StudyProject 'reference'
    Invoke-StudyCommand npm @('run','typecheck')
    Invoke-StudyCommand npm @('install','--no-save','--no-audit','--no-fund','@tanstack/react-query@4.41.0')
    Invoke-StudyCommand npm @('run','typecheck')
    Invoke-StudyCommand npm @('install','--no-save','--no-audit','--no-fund','@tanstack/react-query@5.90.2','react@18.3.1','react-dom@18.3.1','@types/react@18.3.12')
    npm run typecheck | Tee-Object "$work/errors.txt"
    if ($LASTEXITCODE -ne 2) { throw 'Проверьте диагностику TypeScript' }
    $diagnostics = Get-Content "$work/errors.txt" -Raw
    foreach ($site in 'src/api/client.ts(6,','src/app.tsx(2,','src/hooks/use-products.ts(5,','src/server.ts(6,') {
        if (!$diagnostics.Contains($site)) { throw "Эталон изменился, нет ошибки в $site" }
    }
    # Исправляем только четыре причины ошибок в эталонной копии.
    $changes = @{
        'src/app.tsx' = @('Hydrate','HydrationBoundary')
        'src/api/client.ts' = @('cacheTime','gcTime')
        'src/hooks/use-products.ts' = @("useQuery(['products'], fetchProducts)", "useQuery({ queryKey: ['products'], queryFn: fetchProducts })")
        'src/server.ts' = @("prefetchQuery(['products'], fetchProducts)", "prefetchQuery({ queryKey: ['products'], queryFn: fetchProducts })")
    }
    foreach ($file in $changes.Keys) {
        $pair = $changes[$file]
        (Get-Content $file -Raw).Replace($pair[0], $pair[1]) | Set-Content $file -NoNewline -Encoding utf8NoBOM
    }
    Invoke-StudyCommand npm @('run','typecheck')
    $cases = @('4.41.0','5.90.2','outdated')
    # Раунд 0 прогревает каждую команду. Затем циклически меняем порядок.
    foreach ($round in 0..5) {
        foreach ($index in 0..2) {
            $case = $cases[($round + $index) % 3]
            $prefix = "$work/$round-$case"
            if ($case -eq 'outdated') {
                Set-Location "$work/pushup"
                $command = './node_modules/.bin/code-pushup.cmd'
                $arguments = @('collect')
                $report = '.code-pushup/report.md'
            } else {
                Set-Location "$work/frontis"
                $command = './node_modules/.bin/frontis.cmd'
                $arguments = @('run','--upgrade',"@tanstack/react-query@$case")
                $report = '.frontis/result.json'
            }
            $timer = [Diagnostics.Stopwatch]::StartNew()
            & $command @arguments *> "$prefix.log"
            $timer.Stop()
            if ($LASTEXITCODE -ne 0) { throw "Ошибка запуска, см. $prefix.log" }
            Copy-Item $report "$prefix$(Split-Path $report -Extension)"
            if ($case -ne 'outdated') {
                Copy-Item '.frontis/report.html' "$prefix.html"
                $impact = (Get-Content $report -Raw | ConvertFrom-Json).upgradeImpact
                if ($impact.currentVersion -ne '4.36.1' -or $impact.checkedImports -ne 11 -or $impact.skippedImports -ne 0 -or
                    $impact.status -ne 'ok' -or $impact.target.version -ne $case -or $impact.requirements.status -ne 'ok') { throw "Нет данных для $case" }
            }
            "$round,$case,$($timer.ElapsedMilliseconds)" | Tee-Object "$work/times.csv" -Append
        }
    }
    # Сводка сохраняет фактические указания, включая возможные лишние строки.
    foreach ($file in Get-ChildItem "$work/[1-5]-*.json") {
        $impact = (Get-Content $file -Raw | ConvertFrom-Json).upgradeImpact
        $react = $impact.requirements.items | Where-Object name -eq 'react'
        $sites = $impact.findings | ForEach-Object { "$($_.file):$($_.line) $($_.exportedName)" }
        Write-Host "$($file.BaseName) React $($react.status), найдено $($impact.findings.Count): $($sites -join ', ')"
    }
    foreach ($file in Get-ChildItem "$work/[1-5]-outdated.md") {
        Write-Host $file.BaseName
        Get-Content $file | Select-String -SimpleMatch '@tanstack/react-query'
    }
    $rows = Import-Csv "$work/times.csv" -Header Round,Case,Milliseconds | Where-Object Round -ne 0
    foreach ($case in $cases) {
        $times = @($rows | Where-Object Case -eq $case | ForEach-Object { [int]$_.Milliseconds } | Sort-Object)
        if ($times.Count -ne 5) { throw "Неполный замер для $case" }
        Write-Host "$case, медиана в мс: $($times[2])"
    }
} finally { Pop-Location }
