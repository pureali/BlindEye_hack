import { CameraView, useCameraPermissions } from 'expo-camera';
import { useAudioRecorder, AudioModule, RecordingPresets } from 'expo-audio';
import { runCactus, checkForObstacle } from '@/utils/cactus';
import { transcribeAudio } from '@/utils/elevenlabs';
import * as Speech from 'expo-speech';
import * as Haptics from 'expo-haptics';
import KeyEvent from 'react-native-keyevent';
import { Mic, Volume2, Shield, AlertTriangle } from 'lucide-react-native';
import React, { useState, useRef, useEffect } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Colors, BorderRadius, Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';

type AppState = 'waiting' | 'listening' | 'transcribing' | 'processing' | 'speaking' | 'monitoring';

export default function MainScreen() {
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const insets = useSafeAreaInsets();

  // App state
  const [appState, setAppState] = useState<AppState>('waiting');
  const [transcript, setTranscript] = useState('');
  const [response, setResponse] = useState('');
  const [permission, requestPermission] = useCameraPermissions();
  const [audioPermission, setAudioPermission] = useState(false);
  const cameraRef = useRef<CameraView>(null);

  // Audio recording
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const isVolumePressed = useRef(false);
  const isRecording = useRef(false);

  // Continuous monitoring state
  const currentQuery = useRef<string>('');
  const currentQueryType = useRef<'describe' | 'find' | 'navigation' | 'generic'>('generic');
  const isMonitoring = useRef(false);
  const monitoringLoop = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Determine query type from user input
  const getQueryType = (query: string): 'describe' | 'find' | 'navigation' | 'generic' => {
    const q = query.toLowerCase();
    
    // Describe queries - what do you see, what am I seeing, describe, etc.
    if (q.includes('what do you see') || q.includes('what am i seeing') ||
        q.includes('what is in front') || q.includes('describe') ||
        q.includes("what's around") || q.includes('what is around') ||
        q.includes('what can you see') || q.includes('tell me what')) {
      return 'describe';
    }
    
    // Find queries - find, where is, locate, looking for, search
    if (q.includes('find') || q.includes('where is') || q.includes('locate') ||
        q.includes('looking for') || q.includes('search for')) {
      return 'find';
    }
    
    // Navigation queries - can I move, is it safe, go forward, walk, etc.
    if (q.includes('can i move') || q.includes('can i go') || q.includes('can i walk') ||
        q.includes('is it safe') || q.includes('path clear') || q.includes('move forward') ||
        q.includes('go forward') || q.includes('walk forward') || q.includes('any obstacles') ||
        q.includes('blocking')) {
      return 'navigation';
    }
    
    // Generic - anything else
    return 'generic';
  };

  // Request permissions on mount
  useEffect(() => {
    const requestPermissions = async () => {
      if (!permission?.granted) {
        await requestPermission();
      }
      const audioStatus = await AudioModule.requestRecordingPermissionsAsync();
      setAudioPermission(audioStatus.granted);
    };
    requestPermissions();
  }, [permission]);

  // Setup volume button listener
  useEffect(() => {
    const VOLUME_UP_KEYCODE = 24;

    const onKeyDown = (keyEvent: { keyCode: number }) => {
      if (keyEvent.keyCode === VOLUME_UP_KEYCODE && !isVolumePressed.current) {
        console.log('Volume up pressed');
        isVolumePressed.current = true;
        startRecording();
      }
    };

    const onKeyUp = (keyEvent: { keyCode: number }) => {
      if (keyEvent.keyCode === VOLUME_UP_KEYCODE && isVolumePressed.current) {
        console.log('Volume up released');
        isVolumePressed.current = false;
        stopRecording();
      }
    };

    KeyEvent.onKeyDownListener(onKeyDown);
    KeyEvent.onKeyUpListener(onKeyUp);

    return () => {
      KeyEvent.removeKeyDownListener();
      KeyEvent.removeKeyUpListener();
    };
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopMonitoring();
      Speech.stop();
      if (isRecording.current) {
        audioRecorder.stop();
      }
    };
  }, []);

  // Stop the continuous monitoring loop
  const stopMonitoring = () => {
    console.log('Stopping monitoring loop');
    isMonitoring.current = false;
    if (monitoringLoop.current) {
      clearTimeout(monitoringLoop.current);
      monitoringLoop.current = null;
    }
  };

  // Play a safe beep using haptics (since we can't easily play audio)
  const playSafeBeep = async () => {
    // Use haptic feedback as a "beep" indicator
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  // Start the continuous monitoring loop
  const startMonitoringLoop = async () => {
    console.log('=== startMonitoringLoop called ===');
    console.log('currentQuery:', currentQuery.current);
    console.log('isMonitoring:', isMonitoring.current);
    
    if (!currentQuery.current || !isMonitoring.current) {
      console.log('Monitoring stopped: no query or monitoring disabled');
      return;
    }

    setAppState('monitoring');

    try {
      // Capture NEW image from camera
      if (!cameraRef.current) {
        console.log('Camera not ready, retrying in 2s...');
        scheduleNextCheck();
        return;
      }

      console.log('Capturing new image from camera...');
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.5,
        skipProcessing: true,
      });

      if (!photo?.uri) {
        console.log('Failed to capture photo, retrying...');
        scheduleNextCheck();
        return;
      }
      
      if (!isMonitoring.current) {
        console.log('Monitoring was stopped during capture');
        return;
      }

      console.log('=== Sending NEW image to AI with SAME query ===' );
      console.log('Query:', currentQuery.current);
      console.log('New image URI:', photo.uri);
      
      // Send the NEW image with the SAME query to the AI model
      const result = await runCactus(currentQuery.current, photo.uri);
      
      console.log('AI Result:', result);
      
      if (!isMonitoring.current) {
        console.log('Monitoring stopped during AI processing');
        return;
      }

      // Update display
      setResponse(result);
      
      // Determine if we should speak based on query type
      const queryType = currentQueryType.current;
      const hasWarning = result.toUpperCase().includes('STOP') || 
                         result.toUpperCase().includes('CAREFUL') ||
                         result.toUpperCase().includes('APPROACHING') ||
                         result.toUpperCase().includes('BLOCKING') ||
                         result.toUpperCase().includes('OBSTACLE') ||
                         result.toUpperCase().includes('WATCH OUT') ||
                         result.toUpperCase().includes('WARNING');
      
      // Describe queries: always speak
      // Find/Navigation/Generic: only speak if there's a warning
      const shouldSpeak = queryType === 'describe' || hasWarning;
      
      if (shouldSpeak) {
        setAppState('speaking');
        // Wait for speech to complete before continuing
        await new Promise<void>((resolve) => {
          Speech.speak(result, {
            language: 'en-US',
            pitch: 1.0,
            rate: 1.0,
            onDone: () => {
              console.log('Speech completed');
              resolve();
            },
            onStopped: () => {
              console.log('Speech stopped');
              resolve();
            },
            onError: (error) => {
              console.log('Speech error:', error);
              resolve();
            },
          });
        });
        // Small delay after speech to ensure it's fully complete
        await new Promise(resolve => setTimeout(resolve, 1000));
      } else {
        // Silent monitoring - just a haptic tick
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      
      if (isMonitoring.current) {
        setAppState('monitoring');
      }

      // Only continue to next image AFTER speech has completed
      if (isMonitoring.current) {
        console.log('Speech done, sending next image...');
        startMonitoringLoop();
      }

    } catch (error) {
      console.error('Monitoring error:', error);
      if (isMonitoring.current) {
        scheduleNextCheck();
      }
    }
  };

  // scheduleNextCheck is now only used for error recovery
  const scheduleNextCheck = () => {
    if (isMonitoring.current) {
      console.log('Scheduling retry in 500ms after error...');
      monitoringLoop.current = setTimeout(() => {
        startMonitoringLoop();
      }, 500);
    }
  };

  const startRecording = async () => {
    if (isRecording.current) return;

    // Stop everything - monitoring, speech, etc.
    stopMonitoring();
    Speech.stop();
    
    // Reset state
    setAppState('listening');
    setTranscript('Listening...');
    setResponse('');
    currentQuery.current = '';

    try {
      console.log('Starting audio recording...');
      isRecording.current = true;
      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();
      console.log('Audio recording started');
    } catch (error) {
      console.error('Error starting recording:', error);
      isRecording.current = false;
      setTranscript('Error: ' + (error instanceof Error ? error.message : 'Unknown'));
      setTimeout(() => {
        setTranscript('');
        setAppState('waiting');
      }, 3000);
    }
  };

  const stopRecording = async () => {
    if (!isRecording.current) return;

    setTranscript('Transcribing...');
    setAppState('transcribing');

    try {
      console.log('Stopping audio recording...');
      await audioRecorder.stop();
      isRecording.current = false;
      
      await new Promise(resolve => setTimeout(resolve, 100));
      
      const audioUri = audioRecorder.uri;
      console.log('Recording stopped, URI:', audioUri);

      if (!audioUri) {
        throw new Error('No audio recorded');
      }

      // Transcribe with ElevenLabs
      console.log('Transcribing with ElevenLabs...');
      const transcribedText = await transcribeAudio(audioUri);
      console.log('Transcription result:', transcribedText);

      if (transcribedText && transcribedText.trim()) {
        setTranscript(transcribedText);
        currentQuery.current = transcribedText;
        await processInitialQuery(transcribedText);
      } else {
        setTranscript('No speech detected. Try again.');
        setTimeout(() => {
          setTranscript('');
          setAppState('waiting');
        }, 2000);
      }
    } catch (error) {
      console.error('Error stopping recording:', error);
      isRecording.current = false;
      setTranscript('Error: ' + (error instanceof Error ? error.message : 'Unknown'));
      setTimeout(() => {
        setTranscript('');
        setAppState('waiting');
      }, 3000);
    }
  };

  // Process the initial query - speak the response, then start monitoring
  const processInitialQuery = async (userPrompt: string) => {
    setAppState('processing');
    setResponse('');

    // Determine and store query type
    const queryType = getQueryType(userPrompt);
    currentQueryType.current = queryType;
    console.log('Query type detected:', queryType);

    try {
      if (!cameraRef.current) {
        throw new Error('Camera not ready');
      }

      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.5,
        skipProcessing: true,
      });

      if (!photo?.uri) {
        throw new Error('Failed to capture image');
      }

      console.log('Processing initial query:', userPrompt);
      const result = await runCactus(userPrompt, photo.uri);
      
      setResponse(result);
      setAppState('speaking');

      // Speak the initial response
      await new Promise<void>((resolve) => {
        Speech.speak(result, {
          language: 'en-US',
          pitch: 1.0,
          rate: 0.9,
          onDone: resolve,
          onStopped: resolve,
          onError: () => resolve(),
        });
      });

      // Start continuous monitoring loop
      console.log('Starting continuous monitoring...');
      isMonitoring.current = true;
      startMonitoringLoop();
      
    } catch (error) {
      console.error('Error processing:', error);
      setResponse('Error: ' + (error instanceof Error ? error.message : 'Unknown'));
      setAppState('waiting');
    }
  };

  const getStatusText = () => {
    switch (appState) {
      case 'waiting':
        return 'Hold Volume Up to speak';
      case 'listening':
        return 'Listening... Release to process';
      case 'transcribing':
        return 'Transcribing speech...';
      case 'processing':
        return 'Processing with AI...';
      case 'speaking':
        return 'Speaking response...';
      case 'monitoring':
        return 'Monitoring path...';
    }
  };

  const getStatusColor = () => {
    switch (appState) {
      case 'waiting':
        return colors.mutedForeground;
      case 'listening':
        return '#ef4444';
      case 'transcribing':
        return '#f59e0b';
      case 'processing':
        return colors.primary;
      case 'speaking':
        return '#22c55e';
      case 'monitoring':
        return '#3b82f6';
    }
  };

  if (!permission?.granted || !audioPermission) {
    return (
      <View style={[styles.container, styles.centered, { backgroundColor: colors.background }]}>
        <Text style={[styles.statusText, { color: colors.foreground }]}>
          Camera and microphone permissions required
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <CameraView
        ref={cameraRef}
        style={styles.camera}
        facing="back"
      />

      <View style={[styles.overlay, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        {/* Status Indicator */}
        <View style={[styles.statusContainer, { backgroundColor: 'rgba(0,0,0,0.7)' }]}>
          <View style={styles.statusRow}>
            {appState === 'listening' ? (
              <View style={[styles.recordingDot, { backgroundColor: '#ef4444' }]} />
            ) : appState === 'speaking' ? (
              <Volume2 size={24} color={getStatusColor()} />
            ) : appState === 'monitoring' ? (
              <Shield size={24} color={getStatusColor()} />
            ) : appState === 'processing' || appState === 'transcribing' ? (
              <ActivityIndicator size="small" color={getStatusColor()} />
            ) : (
              <Mic size={24} color={getStatusColor()} />
            )}
            <Text style={[styles.statusText, { color: getStatusColor() }]}>
              {getStatusText()}
            </Text>
          </View>
        </View>

        {/* Middle content area */}
        <View style={styles.middleContainer}>
          {/* Current Query Display */}
          {currentQuery.current && appState === 'monitoring' && (
            <View style={[styles.queryContainer, { backgroundColor: 'rgba(59,130,246,0.2)' }]}>
              <Text style={[styles.queryLabel, { color: '#60a5fa' }]}>
                Active Query:
              </Text>
              <Text style={[styles.queryText, { color: '#fff' }]}>
                {currentQuery.current}
              </Text>
            </View>
          )}

          {/* Transcript Display */}
          {transcript && appState !== 'waiting' && appState !== 'monitoring' && (
            <View style={[styles.transcriptContainer, { backgroundColor: 'rgba(0,0,0,0.8)' }]}>
              <Text style={[styles.transcriptLabel, { color: '#9ca3af' }]}>
                You said:
              </Text>
              <ScrollView style={styles.transcriptScroll} showsVerticalScrollIndicator={true}>
                <Text style={[styles.transcriptText, { color: '#fff' }]}>
                  {transcript}
                </Text>
              </ScrollView>
            </View>
          )}

          {/* Response Display */}
          {response && (
            <View style={[styles.responseContainer, { backgroundColor: 'rgba(0,0,0,0.8)' }]}>
              <Text style={[styles.responseLabel, { color: colors.primary }]}>
                AI Response:
              </Text>
              <ScrollView style={styles.responseScroll} showsVerticalScrollIndicator={true}>
                <Text style={[styles.responseText, { color: '#fff' }]}>
                  {response}
                </Text>
              </ScrollView>
            </View>
          )}
        </View>

        {/* Bottom Instructions */}
        <View style={styles.bottomContainer}>
          <View style={[
            styles.instructionPill, 
            { backgroundColor: appState === 'listening' ? 'rgba(239,68,68,0.8)' : 
              appState === 'monitoring' ? 'rgba(59,130,246,0.8)' : 'rgba(0,0,0,0.6)' }
          ]}>
            {appState === 'listening' ? (
              <View style={[styles.recordingDot, { backgroundColor: '#fff' }]} />
            ) : appState === 'monitoring' ? (
              <Shield size={16} color="#fff" />
            ) : (
              <Mic size={16} color="#fff" />
            )}
            <Text style={styles.instructionText}>
              {appState === 'listening' ? 'Recording... Release to send' : 
               appState === 'monitoring' ? 'Monitoring... Volume Up for new query' :
               'Press & hold Volume Up to speak'}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  centered: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  camera: {
    ...StyleSheet.absoluteFillObject,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'space-between',
  },
  statusContainer: {
    margin: Spacing.lg,
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    alignSelf: 'center',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  statusText: {
    fontSize: 16,
    fontWeight: '600',
  },
  recordingDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  middleContainer: {
    flex: 1,
    justifyContent: 'center',
    gap: Spacing.md,
  },
  queryContainer: {
    marginHorizontal: Spacing.lg,
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    borderColor: 'rgba(59,130,246,0.5)',
  },
  queryLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: Spacing.xs,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  queryText: {
    fontSize: 16,
    fontWeight: '500',
  },
  transcriptContainer: {
    marginHorizontal: Spacing.lg,
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    maxHeight: 150,
  },
  transcriptLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: Spacing.xs,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  transcriptScroll: {
    maxHeight: 100,
  },
  transcriptText: {
    fontSize: 18,
    fontWeight: '500',
    lineHeight: 26,
  },
  responseContainer: {
    marginHorizontal: Spacing.lg,
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    maxHeight: 250,
  },
  responseLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: Spacing.xs,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  responseScroll: {
    maxHeight: 200,
  },
  responseText: {
    fontSize: 16,
    lineHeight: 24,
  },
  bottomContainer: {
    alignItems: 'center',
    marginBottom: Spacing.xl,
  },
  instructionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
    borderRadius: BorderRadius.full,
  },
  instructionText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '500',
  },
});
