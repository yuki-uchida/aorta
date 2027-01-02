# speak.ps1 FOLDER : a caller's question and an assistant's answer, spoken by Windows.
param([string]$folder)
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SelectVoice('Microsoft Zira Desktop')

function Write-Speech([string]$name, [int]$rate, [string]$text) {
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo($rate, 'Sixteen', 'Mono')
    $voice.SetOutputToWaveFile((Join-Path $folder $name), $format)
    $voice.Speak($text)
    $voice.SetOutputToNull()
}
Write-Speech 'ask.wav' 16000 'I would like to book a table for two this evening'
Write-Speech 'barge.wav' 16000 'Actually wait a second, please make that four people at eight o clock instead'
Write-Speech 'answer.wav' 24000 'Of course. Your table for two is booked for seven this evening. Is there anything else that I can do for you today?'
$voice.Dispose()
