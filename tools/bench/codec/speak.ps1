# speak.ps1 FOLDER : the speech of the codec benchmark, spoken by Windows, once at 16 kHz and once at 48 kHz.
param([Parameter(Mandatory)][string]$folder)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SelectVoice('Microsoft Zira Desktop')
$text = 'Of course. Your table for two is booked for seven this evening. Is there anything else that I can do for you today? ' +
    'The chef suggests the fish soup, fresh bread with olive oil, and a small chocolate cake to share. ' +
    'Please tell us if any guest has an allergy, so that the kitchen can prepare something safe and tasty. ' +
    'Parking is free after six, the entrance is on the north side, and the station is five minutes away on foot. ' +
    'Thank you for calling. We look forward to seeing you, and we wish you a pleasant afternoon.'
foreach ($rate in 16000, 48000) {
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo($rate, 'Sixteen', 'Mono')
    $voice.SetOutputToWaveFile((Join-Path $folder "speech$($rate / 1000).wav"), $format)
    $voice.Speak($text)
    $voice.SetOutputToNull()
}
$voice.Dispose()
