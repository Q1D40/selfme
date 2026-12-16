param(
    [string]$Helper,
    [switch]$Fixture,
    [string]$StateFile,
    [string]$SourcePath = $PSCommandPath
)

$ErrorActionPreference = 'Stop'

if ($Fixture) {
    Add-Type -AssemblyName PresentationFramework
    $primary = [Windows.Window]::new()
    $primary.Title = 'SelfMe Computer Use Check'
    $primary.Left = 120
    $primary.Top = 100
    $primary.Width = 460
    $primary.Height = 260
    $panel = [Windows.Controls.StackPanel]::new()
    $panel.Background = [Windows.Media.Brushes]::AliceBlue
    $panel.Margin = [Windows.Thickness]::new(10)
    $input = [Windows.Controls.TextBox]::new()
    $input.Margin = [Windows.Thickness]::new(25)
    [Windows.Automation.AutomationProperties]::SetName($input, 'Fixture entry')
    $button = [Windows.Controls.Button]::new()
    $button.Content = 'Apply'
    $button.Width = 106
    $button.Height = 34
    $result = [Windows.Controls.TextBlock]::new()
    $result.Text = 'Ready'
    $result.Margin = [Windows.Thickness]::new(25, 10, 25, 10)
    $gestures = [Windows.Controls.TextBlock]::new()
    $gestures.Text = 'Gesture surface'
    $gestures.Padding = [Windows.Thickness]::new(12)
    $gestures.Background = [Windows.Media.Brushes]::LightBlue
    [Windows.Automation.AutomationProperties]::SetName($gestures, 'Gesture surface')
    $gestures.Add_PreviewMouseWheel({ $result.Text = 'Scroll received' })
    $gestures.Add_PreviewMouseMove({
        if ($args[1].LeftButton -eq [Windows.Input.MouseButtonState]::Pressed) { $result.Text = 'Drag received' }
    })
    $script:count = 0
    $button.Add_Click({
        $script:count++
        $result.Text = "Applied $script:count"
    })
    foreach ($control in @($input, $button, $result, $gestures)) { [void]$panel.Children.Add($control) }
    $primary.Content = $panel

    $other = [Windows.Window]::new()
    $other.Title = 'SelfMe Computer Use Check - Second Window'
    $other.Left = 655
    $other.Top = 100
    $other.Width = 300
    $other.Height = 180
    $other.Content = 'This window is outside the confirmed scope.'

    $timer = [Windows.Threading.DispatcherTimer]::new()
    $timer.Interval = [TimeSpan]::FromMilliseconds(60)
    $timer.Add_Tick({
        if (Test-Path "$StateFile.stop") { $timer.Stop(); $primary.Close(); return }
        if (Test-Path "$StateFile.other") {
            Remove-Item "$StateFile.other"
            $other.Show()
            [void]$other.Activate()
        }
        if (Test-Path "$StateFile.primary") {
            Remove-Item "$StateFile.primary"
            [void]$primary.Activate()
        }
    })
    $primary.Add_ContentRendered({ [void]$primary.Activate(); $timer.Start(); [IO.File]::WriteAllText($StateFile, 'ready') })
    $primary.Add_Closed({ $other.Close() })
    [void]$primary.ShowDialog()
    return
}

function Check([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Invoke-Helper($Operation, $Fields = @{}, [switch]$AllowFailure) {
    $id = [Guid]::NewGuid().ToString()
    $Fields.id = $id
    $Fields.operation = $Operation
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Fields | ConvertTo-Json -Compress -Depth 15) + "`n")
    $stream = $native.StandardInput.BaseStream
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    $reading = $native.StandardOutput.ReadLineAsync()
    if (!$reading.Wait(14000)) { throw "Native helper did not reply to $Operation" }
    $reply = $reading.Result | ConvertFrom-Json
    Check ($reply.id -eq $id) "Unexpected reply to $Operation"
    if ($AllowFailure) { return $reply }
    Check $reply.ok "${Operation} failed [$($reply.code)] $($reply.error)"
    return $reply.value
}

function Wait-For([scriptblock]$Read, [string]$Message) {
    $limit = [DateTime]::UtcNow.AddSeconds(9)
    do {
        $value = & $Read
        if ($value) { return $value }
        Start-Sleep -Milliseconds 80
    } while ([DateTime]::UtcNow -lt $limit)
    throw $Message
}

function Point-Of($Window, $Control) {
    @{
        x = ($Control.bounds.x + $Control.bounds.width / 2 - $Window.bounds.x) / ($Window.bounds.width - 1)
        y = ($Control.bounds.y + $Control.bounds.height / 2 - $Window.bounds.y) / ($Window.bounds.height - 1)
    }
}

$Helper = [IO.Path]::GetFullPath($Helper)
$directory = Join-Path ([IO.Path]::GetTempPath()) ('selfme-computer-use-' + [Guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $directory)
$state = Join-Path $directory 'window'
$native = $null
$process = $null
$errorLog = $null
try {
    # Execute exactly this checked-in fixture on an ordinary STA desktop thread.
    $source = [IO.File]::ReadAllText($SourcePath)
    $boundary = $source.IndexOf("`nfunction Check(", [StringComparison]::Ordinal)
    Check ($boundary -gt 0) 'Could not locate the sample-window fixture code'
    $source = $source.Substring(0, $boundary)
    $fixtureCommand = "& { $source } -Fixture -StateFile '$($state.Replace("'", "''"))'"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($fixtureCommand))
    $process = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList @('-NoProfile', '-STA', '-EncodedCommand', $encoded)
    [void](Wait-For { Test-Path $state } 'Fixture window did not start')

    $start = [Diagnostics.ProcessStartInfo]::new($Helper)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $native = [Diagnostics.Process]::Start($start)
    $native.StandardInput.AutoFlush = $true
    $errorLog = $native.StandardError.ReadToEndAsync()

    $permissions = Invoke-Helper 'permissions'
    Check ($permissions.screen -and $permissions.input) 'Windows desktop capabilities are unavailable'
    $calculator = Get-StartApps | Where-Object AppID -Like '*WindowsCalculator*!*' | Select-Object -First 1
    Check ($null -ne $calculator) 'The standard Calculator app is unavailable'
    $app = @(Invoke-Helper 'find' @{ application = $calculator.AppID })
    Check ($app.Count -eq 1) 'The exact installed app was not found'
    $lookup = @{ application = $app[0].name; applicationId = $app[0].id }
    Check (@(Invoke-Helper 'list' $lookup).Count -eq 0) 'Calculator already has a window. Close it before running this isolated check.'
    Check ((Invoke-Helper 'launch' @{ applicationId = $app[0].id }).launched) 'The approved app did not launch'
    $calculatorWindow = Wait-For { @(Invoke-Helper 'list' $lookup) | Select-Object -First 1 } 'The launched app did not produce a scoped window'
    $appStatus = Invoke-Helper 'applicationState' @{ applicationId = $app[0].id }
    Check ($appStatus.running -and $appStatus.windowReady) 'The installed app did not report a ready window'
    $reuse = Invoke-Helper 'launch' @{ applicationId = $app[0].id }
    Check ($reuse.disposition -eq 'reused') 'The app launcher did not reuse the running instance'
    Check ((Invoke-Helper 'focus' @{ window = $calculatorWindow }).focused) 'The owned Calculator window did not take focus'
    Check ((Invoke-Helper 'closeWindow' @{ window = $calculatorWindow }).closed) 'The selected Calculator window did not close'
    [IO.File]::WriteAllText("$state.primary", '')
    $windows = @(Invoke-Helper 'list' @{ application = $process.ProcessName; title = 'SelfMe Computer Use Check' })
    Check ($windows.Count -eq 1) 'Expected only the owned fixture window'
    $window = $windows[0]
    Check ($window.pid -eq $process.Id) 'Selected another process'
    [void](Wait-For { (Invoke-Helper 'state' @{ window = $window }).focused } 'Fixture did not become the foreground window')

    $first = Invoke-Helper 'observe' @{ window = $window; screenshot = $true }
    Add-Type -AssemblyName System.Drawing
    $image = [IO.MemoryStream]::new([Convert]::FromBase64String($first.png))
    $bitmap = [Drawing.Bitmap]::new($image)
    try {
        Check ($bitmap.Width -eq $first.width -and $bitmap.Height -eq $first.height) 'Capture dimensions were invalid'
        $colors = [Collections.Generic.HashSet[int]]::new()
        for ($y = 0; $y -lt $bitmap.Height; $y += 19) {
            for ($x = 0; $x -lt $bitmap.Width; $x += 19) { [void]$colors.Add($bitmap.GetPixel($x, $y).ToArgb()) }
        }
        Check ($colors.Count -gt 4) 'Capture returned a blank frame'
    } finally { $bitmap.Dispose(); $image.Dispose() }
    $entry = $first.elements | Where-Object { $_.name -eq 'Fixture entry' } | Select-Object -First 1
    $apply = $first.elements | Where-Object { $_.name -eq 'Apply' } | Select-Object -First 1
    Check ($entry.editable -and $apply.press) 'UI Automation did not expose the fixture controls'
    $sample = 'SelfMe ' + [char]0x4E2D + [char]0x6587
    Check ((Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'type'; text = $sample }; element = $entry }).verified) 'The control did not verify its Unicode text'
    $typed = Invoke-Helper 'observe' @{ window = $window; screenshot = $false }
    $entry = $typed.elements | Where-Object { $_.name -eq 'Fixture entry' } | Select-Object -First 1
    Check ($entry.value -eq $sample) 'UI Automation lost Unicode input'
    [void](Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'click' }; element = $apply })
    [void](Wait-For { (Invoke-Helper 'observe' @{ window = $window }).elements | Where-Object name -eq 'Applied 1' } 'Accessibility action did not activate the button')

    $clicked = Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'click'; point = (Point-Of $window $apply) } }
    Check ($null -ne $clicked.point) 'SendInput did not report its pointer position'
    [void](Wait-For { (Invoke-Helper 'observe' @{ window = $window }).elements | Where-Object name -eq 'Applied 2' } 'Coordinate click did not reach the button')
    [void](Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'click'; point = (Point-Of $window $entry) } })
    [void](Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'key'; key = 'a'; modifiers = @('control') } })
    [void](Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'type'; text = ($sample + '!') } })
    [void](Wait-For { (Invoke-Helper 'observe' @{ window = $window }).elements | Where-Object value -eq ($sample + '!') } 'SendInput did not deliver Unicode keys')

    [IO.File]::WriteAllText("$state.other", '')
    [void](Wait-For { !(Invoke-Helper 'state' @{ window = $window }).focused } 'The other fixture window did not take focus')
    $blocked = Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'click'; point = (Point-Of $window $apply) } } -AllowFailure
    Check (!$blocked.ok -and $blocked.code -eq 'focus_changed') 'Input reached a window after it lost focus'
    [IO.File]::WriteAllText("$state.primary", '')
    [void](Wait-For { (Invoke-Helper 'state' @{ window = $window }).focused } 'Returning to the chosen window did not restore focus')
    $last = Invoke-Helper 'observe' @{ window = $window; screenshot = $true }
    Check ($null -ne ($last.elements | Where-Object name -eq 'Applied 2')) 'The blocked click changed the fixture'
    Check ($last.png -ne $first.png) 'The second screenshot did not reflect the changes'
    $surface = $last.elements | Where-Object name -eq 'Gesture surface' | Select-Object -First 1
    Check ($null -ne $surface.bounds) 'The gesture surface is unavailable'
    $point = Point-Of $window $surface
    [void](Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'scroll'; point = $point; deltaY = 120 } })
    [void](Wait-For { (Invoke-Helper 'observe' @{ window = $window }).elements | Where-Object name -eq 'Scroll received' } 'The fixture did not receive scroll events')
    [void](Invoke-Helper 'act' @{ window = $window; action = @{ kind = 'drag'; point = $point; destination = @{ x = $point.x + 0.15; y = $point.y } } })
    [void](Wait-For { (Invoke-Helper 'observe' @{ window = $window }).elements | Where-Object name -eq 'Drag received' } 'The fixture did not receive drag events')
    [pscustomobject]@{ passed = $true; windows = $windows.Count; capture = "$($first.width)x$($first.height)"; accessibility = $true; coordinateInput = $true; unicode = $true; scroll = $true; drag = $true; focusGuard = $true; freshCapture = $true; nativeLookupLaunchAndClose = $true } | ConvertTo-Json -Compress
} finally {
    if ($native) {
        $native.StandardInput.Close()
        if (!$native.WaitForExit(2500)) { $native.Kill(); [void]$native.WaitForExit(1500) }
        if ($errorLog -and $errorLog.IsCompleted -and $errorLog.Result) { [Console]::Error.WriteLine($errorLog.Result) }
        $native.Dispose()
    }
    if ($process) {
        [IO.File]::WriteAllText("$state.stop", '')
        if (!$process.WaitForExit(2500)) { Stop-Process -Id $process.Id -ErrorAction SilentlyContinue }
    }
    Remove-Item -LiteralPath $directory -Recurse -Force
}
