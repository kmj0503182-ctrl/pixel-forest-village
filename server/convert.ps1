# 픽셀 숲속 마을 - 문서 변환기 (한글·옛 워드 → PDF)
# PC에 설치된 한컴오피스를 화면 없이 써서 변환합니다.
param([string]$Kind, [string]$Src, [string]$Dst)
$ErrorActionPreference = 'Stop'
try {
  switch ($Kind) {
    'hwp' {
      $h = New-Object -ComObject HWPFrame.HwpObject
      try { $h.RegisterModule('FilePathCheckDLL', 'FilePathCheckerModule') | Out-Null } catch {}
      try { $h.XHwpWindows.Item(0).Visible = $false } catch {}
      try {
        if (-not $h.Open($Src, '', 'forceopen:true;versionwarning:false')) { throw '한글 파일을 열지 못했어요' }
        if (-not $h.SaveAs($Dst, 'PDF', '')) { throw 'PDF로 저장하지 못했어요' }
      } finally { try { $h.Clear(1) } catch {}; try { $h.Quit() } catch {} }
    }
    default { throw "모르는 종류: $Kind" }
  }
  if (-not (Test-Path -LiteralPath $Dst)) { throw '변환 파일이 만들어지지 않았어요' }
  Write-Output 'OK'
} catch {
  Write-Output ("ERR " + $_.Exception.Message)
  exit 1
}
