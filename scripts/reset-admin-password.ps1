# Interactive admin password reset for staging Supabase.
# Opens a Windows form; never prints the password or service role key to the console.
param(
  [string]$Email = 'trackruntime@gmail.com',
  [string]$SupabaseUrl = 'https://zqoxnpsyylpwsxdpusuj.supabase.co'
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Reset RunTime admin password'
$form.Size = New-Object System.Drawing.Size(480, 400)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true

function Add-Label([string]$text, [int]$x, [int]$y) {
  $lbl = New-Object System.Windows.Forms.Label
  $lbl.Text = $text
  $lbl.Location = New-Object System.Drawing.Point($x, $y)
  $lbl.AutoSize = $true
  $form.Controls.Add($lbl)
  return $lbl
}

function Add-TextBox([int]$x, [int]$y, [int]$width, [bool]$password) {
  $tb = New-Object System.Windows.Forms.TextBox
  $tb.Location = New-Object System.Drawing.Point($x, $y)
  $tb.Width = $width
  if ($password) { $tb.UseSystemPasswordChar = $true }
  $form.Controls.Add($tb)
  return $tb
}

[void](Add-Label 'Account' 20 18)
$txtEmail = Add-TextBox 20 40 420 $false
$txtEmail.Text = $Email
$txtEmail.ReadOnly = $true

[void](Add-Label 'New password' 20 78)
$txtPass = Add-TextBox 20 100 420 $true

[void](Add-Label 'Confirm password' 20 138)
$txtConfirm = Add-TextBox 20 160 420 $true

[void](Add-Label 'Supabase service role key (Project Settings → API)' 20 198)
$txtService = Add-TextBox 20 220 420 $true
if ($env:SUPABASE_SERVICE_ROLE_KEY) {
  $txtService.Text = $env:SUPABASE_SERVICE_ROLE_KEY
}

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = 'Enter the new password and service role key, then click Reset.'
$lblStatus.Location = New-Object System.Drawing.Point(20, 258)
$lblStatus.Size = New-Object System.Drawing.Size(420, 40)
$form.Controls.Add($lblStatus)

$btnReset = New-Object System.Windows.Forms.Button
$btnReset.Text = 'Reset password'
$btnReset.Location = New-Object System.Drawing.Point(230, 315)
$btnReset.Width = 130
$form.Controls.Add($btnReset)

$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text = 'Cancel'
$btnCancel.Location = New-Object System.Drawing.Point(370, 315)
$btnCancel.Width = 70
$btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($btnCancel)
$form.CancelButton = $btnCancel

$scriptDir = $PSScriptRoot
if (-not $scriptDir) { $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path }
$resultPath = Join-Path $env:TEMP 'runtime-admin-reset-result.json'

$btnReset.Add_Click({
  $pass = $txtPass.Text
  $confirm = $txtConfirm.Text
  $serviceKey = $txtService.Text.Trim()

  if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 8) {
    $lblStatus.ForeColor = [System.Drawing.Color]::Firebrick
    $lblStatus.Text = 'Password must be at least 8 characters.'
    return
  }
  if ($pass -cne $confirm) {
    $lblStatus.ForeColor = [System.Drawing.Color]::Firebrick
    $lblStatus.Text = 'Passwords do not match.'
    return
  }
  if ([string]::IsNullOrWhiteSpace($serviceKey) -and -not $env:SUPABASE_SERVICE_ROLE_KEY) {
    $lblStatus.ForeColor = [System.Drawing.Color]::Firebrick
    $lblStatus.Text = 'Paste the staging service role key from Supabase → Project Settings → API.'
    return
  }

  $lblStatus.ForeColor = [System.Drawing.Color]::DimGray
  $lblStatus.Text = 'Resetting…'
  $form.Refresh()

  $payload = @{
    email = $txtEmail.Text.Trim()
    password = $pass
    supabaseUrl = $SupabaseUrl
    serviceRoleKey = $serviceKey
  } | ConvertTo-Json -Compress

  $payloadPath = Join-Path $env:TEMP 'runtime-admin-reset-payload.json'
  Set-Content -Path $payloadPath -Value $payload -Encoding utf8

  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    $lblStatus.ForeColor = [System.Drawing.Color]::Firebrick
    $lblStatus.Text = 'Node.js not found on PATH.'
    return
  }

  $runner = Join-Path $scriptDir 'reset-admin-password.mjs'
  $proc = Start-Process -FilePath $node.Source -ArgumentList @($runner, "`"$payloadPath`"", "`"$resultPath`"") -Wait -PassThru -NoNewWindow
  Remove-Item -Path $payloadPath -Force -ErrorAction SilentlyContinue

  if (-not (Test-Path $resultPath)) {
    $lblStatus.ForeColor = [System.Drawing.Color]::Firebrick
    $lblStatus.Text = "Reset failed (exit $($proc.ExitCode))."
    return
  }

  $result = Get-Content $resultPath -Raw | ConvertFrom-Json
  Remove-Item -Path $resultPath -Force -ErrorAction SilentlyContinue

  if ($result.ok) {
    $lblStatus.ForeColor = [System.Drawing.Color]::DarkGreen
    $lblStatus.Text = "Password updated for $($result.email)."
    Start-Sleep -Milliseconds 900
    $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.Close()
  } else {
    $lblStatus.ForeColor = [System.Drawing.Color]::Firebrick
    $lblStatus.Text = [string]$result.error
  }
})

[void]$form.ShowDialog()
if ($form.DialogResult -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output 'Password reset succeeded.'
  exit 0
}
Write-Output 'Password reset cancelled or failed.'
exit 1
