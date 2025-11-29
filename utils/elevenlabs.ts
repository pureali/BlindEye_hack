import {
  readAsStringAsync,
  writeAsStringAsync,
  cacheDirectory,
  EncodingType,
} from 'expo-file-system/legacy';

const ELEVENLABS_API_KEY = '2eaa4a693f60550640b15d3fddd7cb6e7be800a067d389fd0f2f22aa5fe120aa';

/**
 * Transcribe audio file using ElevenLabs Speech-to-Text API
 * @param audioUri - The URI of the audio file to transcribe
 * @returns The transcribed text
 */
export async function transcribeAudio(audioUri: string): Promise<string> {
  try {
    console.log('=== ElevenLabs STT ===');
    console.log('Audio URI:', audioUri);

    // Determine file extension and MIME type from URI
    const extension = audioUri.split('.').pop()?.toLowerCase() || 'm4a';
    let mimeType = 'audio/m4a';
    if (extension === '3gp') {
      mimeType = 'audio/3gpp';
    } else if (extension === 'mp3') {
      mimeType = 'audio/mpeg';
    } else if (extension === 'wav') {
      mimeType = 'audio/wav';
    } else if (extension === 'webm') {
      mimeType = 'audio/webm';
    } else if (extension === 'mp4' || extension === 'm4a') {
      mimeType = 'audio/mp4';
    }
    
    console.log('File extension:', extension, 'MIME type:', mimeType);

    // Create form data with the audio file
    const formData = new FormData();
    
    // For React Native, we need to pass the file info in a specific format
    // The key must be 'file' not 'audio' for ElevenLabs API
    const audioFile = {
      uri: audioUri,
      type: mimeType,
      name: `recording.${extension}`,
    } as any;
    
    formData.append('file', audioFile);
    formData.append('model_id', 'scribe_v1');

    console.log('Sending to ElevenLabs STT API...');
    console.log('File object:', JSON.stringify(audioFile));

    const response = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: {
        'xi-api-key': ELEVENLABS_API_KEY,
        'Accept': 'application/json',
      },
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('ElevenLabs API error:', response.status, errorText);
      throw new Error(`ElevenLabs API error: ${response.status} - ${errorText}`);
    }

    const result = await response.json();
    console.log('ElevenLabs STT result:', JSON.stringify(result));

    // The API returns { text: "transcribed text" }
    return result.text || '';
  } catch (error) {
    console.error('ElevenLabs transcription error:', error);
    throw error;
  }
}

/**
 * Generate speech from text using ElevenLabs Text-to-Speech API
 * @param text - The text to convert to speech
 * @param voiceId - The voice ID to use (default: Rachel)
 * @returns The URI of the generated audio file
 */
export async function textToSpeech(text: string, voiceId: string = '21m00Tcm4TlvDq8ikWAM'): Promise<string> {
  try {
    console.log('=== ElevenLabs TTS ===');
    console.log('Text:', text.substring(0, 100) + '...');

    const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
      method: 'POST',
      headers: {
        'xi-api-key': ELEVENLABS_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: text,
        model_id: 'eleven_monolingual_v1',
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.5,
        },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('ElevenLabs TTS API error:', response.status, errorText);
      throw new Error(`ElevenLabs TTS API error: ${response.status} - ${errorText}`);
    }

    // Get the audio as a blob and save it
    const audioBlob = await response.blob();
    const audioUri = cacheDirectory + `tts_${Date.now()}.mp3`;
    
    // Convert blob to base64 and save
    const reader = new FileReader();
    return new Promise((resolve, reject) => {
      reader.onloadend = async () => {
        try {
          const base64data = (reader.result as string).split(',')[1];
          await writeAsStringAsync(audioUri, base64data, {
            encoding: EncodingType.Base64,
          });
          console.log('TTS audio saved to:', audioUri);
          resolve(audioUri);
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(audioBlob);
    });
  } catch (error) {
    console.error('ElevenLabs TTS error:', error);
    throw error;
  }
}
