Get-Process -Name 'Code - OSS' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*vscode-src*' } | Stop-Process -Force -ErrorAction SilentlyContinue
