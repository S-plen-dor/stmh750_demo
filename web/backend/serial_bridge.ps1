# USART2 直连桥：串口 <-> 本机后端 TCP 3100（绕过 4G，用于本地全链路测试/演示）
# 用法: 右键"使用 PowerShell 运行"，或:  powershell -ExecutionPolicy Bypass -File serial_bridge.ps1 -Port COM6
param(
    [string]$Port = "COM6",          # 改成你 USB-TTL 实际的 COM 号（设备管理器里看）
    [int]$Baud = 460800,
    [string]$Server = "127.0.0.1",
    [int]$TcpPort = 3100
)

$sp = New-Object System.IO.Ports.SerialPort $Port, $Baud, ([System.IO.Ports.Parity]::None), 8, ([System.IO.Ports.StopBits]::One)
$sp.ReadBufferSize = 1048576
$sp.WriteBufferSize = 1048576
$sp.Open()
Write-Host "串口 $Port @ $Baud 已打开"

$tcp = New-Object System.Net.Sockets.TcpClient($Server, $TcpPort)
$tcp.NoDelay = $true
$ns = $tcp.GetStream()
Write-Host "已连接后端 ${Server}:${TcpPort}，开始透传（Ctrl+C 退出）"

$up = New-Object byte[] 65536
$down = New-Object byte[] 65536
$upTotal = 0

try {
    while ($true) {
        $busy = $false

        $n = $sp.BytesToRead
        if ($n -gt 0) {
            if ($n -gt $up.Length) { $n = $up.Length }
            $r = $sp.Read($up, 0, $n)
            $ns.Write($up, 0, $r)
            $upTotal += $r
            $busy = $true
        }

        if ($ns.DataAvailable) {
            $r = $ns.Read($down, 0, $down.Length)
            if ($r -gt 0) { $sp.Write($down, 0, $r) }
            $busy = $true
        }

        if (-not $busy) { Start-Sleep -Milliseconds 2 }
    }
}
finally {
    Write-Host "`n共上行 $upTotal 字节"
    $sp.Close()
    $tcp.Close()
}
