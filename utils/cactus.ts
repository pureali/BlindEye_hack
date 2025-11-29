//ANDROID_HOME=/home/ali/Android/Sdk npx expo run:android
import { CactusLM, type Message } from 'cactus-react-native';
import { File } from 'expo-file-system/next';
import { detectAndAnalyze, formatSceneForAI, type SceneAnalysis, type DetectedObjectInfo } from './mlkit-detection';

// Clean AI output - remove special tokens
function cleanResponse(text: string): string {
  let cleaned = text.trim();
  // Remove special tokens like <|im_end|>, <|endoftext|>, etc.
  cleaned = cleaned.replace(/<[^>]*>/g, '');
  // Remove excessive whitespace
  cleaned = cleaned.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned;
}

// Limit response to 1 sentence and 20 words max
function limitResponse(text: string): string {
  const cleaned = text.trim();
  
  // Split into sentences
  const sentences = cleaned.match(/[^.!?]+[.!?]+/g) || [cleaned];
  
  // Take only 1 sentence
  let result = sentences[0]?.trim() || cleaned;
  
  // Check word count - max 20 words
  const words = result.split(/\s+/);
  if (words.length > 20) {
    result = words.slice(0, 20).join(' ');
    if (!result.match(/[.!?]$/)) {
      result += '.';
    }
  }
  
  return result || cleaned.substring(0, 100);
}

// Search for a specific object in MLKit results
function findObjectInScene(sceneAnalysis: SceneAnalysis | null, targetObject: string): DetectedObjectInfo | null {
  if (!sceneAnalysis || sceneAnalysis.objects.length === 0) {
    return null;
  }
  
  const targetLower = targetObject.toLowerCase();
  
  // First try exact match
  let found = sceneAnalysis.objects.find(obj => 
    obj.label.toLowerCase() === targetLower
  );
  
  // Then try partial match
  if (!found) {
    found = sceneAnalysis.objects.find(obj => 
      obj.label.toLowerCase().includes(targetLower) ||
      targetLower.includes(obj.label.toLowerCase())
    );
  }
  
  return found || null;
}

// Format a "find object" response from MLKit data
function formatFindResponse(targetObject: string, found: DetectedObjectInfo | null): string {
  if (!found) {
    return `Not found. ${targetObject} is not visible. Try turning slowly to scan the area.`;
  }
  
  const absAngle = Math.abs(found.angleOffset);
  const turnDir = found.angleOffset < -5 ? 'left' : found.angleOffset > 5 ? 'right' : '';
  
  if (absAngle < 10) {
    // Object is straight ahead
    return `Found ${found.label} straight ahead, about ${found.estimatedSteps} steps away.`;
  } else {
    return `Found ${found.label} to your ${found.direction}, about ${found.estimatedSteps} steps. Turn ${absAngle} degrees ${turnDir}.`;
  }
}

export async function runCactus(prompt: string = "What is the capital of France?", imagePath?: string): Promise<string> {
  try {
    console.log('=== runCactus called ===');
    console.log('Prompt:', prompt);
    console.log('Image path received:', imagePath);
    
    // Run MLKit object detection first if we have an image
    let sceneAnalysis: SceneAnalysis | null = null;
    let mlkitContext = '';
    
    // Check query type early to determine behavior
    const promptLower = prompt.toLowerCase();
    const isDescribeQuery = promptLower.includes('what do you see') ||
                            promptLower.includes('what am i seeing') ||
                            promptLower.includes('what is in front') ||
                            promptLower.includes('describe') ||
                            promptLower.includes("what's around") ||
                            promptLower.includes('what is around');
    
    if (imagePath) {
      try {
        const file = new File(imagePath);
        const exists = file.exists;
        console.log('File exists:', exists);
        
        if (!exists) {
          console.error('ERROR: Image file does not exist at path:', imagePath);
          throw new Error(`Image file does not exist: ${imagePath}`);
        }
        
        console.log('Image file exists! URI:', file.uri);
        
        // Run MLKit detection to get object positions and distances
        console.log('Running MLKit object detection...');
        sceneAnalysis = await detectAndAnalyze(imagePath, 1920, 1080);
        mlkitContext = formatSceneForAI(sceneAnalysis);
        console.log('MLKit analysis:', mlkitContext);
        
        // For describe queries, skip obstacle warnings - just describe
        // For other queries, check for blocking obstacles
        if (!isDescribeQuery && !sceneAnalysis.pathClear && sceneAnalysis.mainObstacle && sceneAnalysis.mainObstacle.coversFrame) {
          const obstacle = sceneAnalysis.mainObstacle;
          const stopMessage = `Stop, ${obstacle.label} ahead.`;
          console.log('MLKit STOP - obstacle covers frame:', stopMessage);
          return stopMessage;
        }
        
      } catch (fileError) {
        console.error('Error with image/MLKit:', fileError);
        // Continue without MLKit data
      }
    }
    
    // Use vision-capable model if image is provided, otherwise use text model
    const modelName = imagePath ? 'lfm2-vl-450m' : 'lfm2-1.2b';
    console.log('Using model:', modelName);
    
    const cactusLM = new CactusLM({ model: modelName });
    
    console.log('Starting model download...');
    
    // Download the model
    await cactusLM.download({
      onProgress: (progress: number) => console.log(`Download: ${Math.round(progress * 100)}%`)
    });
    
    console.log('Model downloaded, generating completion...');
    
    // Check if this is a "find object" query
    const isFindQuery = promptLower.includes('find') || 
                        promptLower.includes('where is') || 
                        promptLower.includes('locate') ||
                        promptLower.includes('looking for') ||
                        promptLower.includes('search for');
    
    // Extract the target object from the query
    let targetObject = '';
    if (isFindQuery) {
      // Try to extract what they're looking for
      const findMatch = prompt.match(/find\s+(the\s+)?(\w+)/i) ||
                       prompt.match(/where\s+is\s+(the\s+)?(\w+)/i) ||
                       prompt.match(/locate\s+(the\s+)?(\w+)/i) ||
                       prompt.match(/looking\s+for\s+(the\s+)?(\w+)/i) ||
                       prompt.match(/search\s+for\s+(the\s+)?(\w+)/i);
      targetObject = findMatch ? findMatch[2] : '';
    }
    
    // Build system prompt - concise blind assistance
    // IMPORTANT: Never ask questions
    const mlkitHint = sceneAnalysis && sceneAnalysis.objects.length > 0
      ? ` ${sceneAnalysis.objects.length} objects visible.`
      : '';
    
    let systemContent = `You are a blind assistant. Never ask questions. Under 20 words. Describe scene calmly.${mlkitHint}`;
    
    if (isDescribeQuery) {
      // For describe: ONLY describe objects, NO navigation instructions, NO warnings
      systemContent = `You are a blind assistant. Never ask questions. Under 20 words. Just name the objects you see and their positions (left/center/right). No warnings, no navigation advice.`;
    } else if (isFindQuery) {
      systemContent = `You are a blind assistant. Never ask questions. Under 20 words. State if found, direction, steps.${mlkitHint}`;
    }
    
    const systemMessage: Message = {
      role: 'system',
      content: systemContent,
    };
    
    // Build user message - keep it simple, don't dump MLKit data into prompt
    let userContent = prompt;
    
    // For find queries, if MLKit found the target, use that directly instead of confusing the AI
    if (isFindQuery && targetObject && sceneAnalysis) {
      const foundInMLKit = findObjectInScene(sceneAnalysis, targetObject);
      if (foundInMLKit) {
        // MLKit found it - return directly without AI to avoid confusion
        const absAngle = Math.abs(foundInMLKit.angleOffset);
        const turnDir = foundInMLKit.angleOffset < -5 ? 'left' : foundInMLKit.angleOffset > 5 ? 'right' : '';
        
        let response = '';
        if (absAngle < 10) {
          response = `Found ${foundInMLKit.label} straight ahead, about ${foundInMLKit.estimatedSteps} steps away.`;
        } else {
          response = `Found ${foundInMLKit.label} to your ${foundInMLKit.direction}, about ${foundInMLKit.estimatedSteps} steps. Turn ${absAngle} degrees ${turnDir}.`;
        }
        
        // Check for obstacles in path
        if (!sceneAnalysis.pathClear && sceneAnalysis.mainObstacle) {
          response += ` Careful, ${sceneAnalysis.mainObstacle.label} in path.`;
        }
        
        console.log('Using MLKit direct response:', response);
        return response;
      }
    }
    
    // For describe queries or when MLKit didn't find target, use AI with simple prompt
    
    const userMessage: Message = {
      role: 'user',
      content: userContent,
    };
    
    // Add image if provided
    if (imagePath) {
      userMessage.images = [imagePath];
      console.log('Message being sent:', JSON.stringify(userMessage, null, 2));
    }
    
    const messages: Message[] = [systemMessage, userMessage];
    console.log('Calling cactusLM.complete with messages...');
    const result = await cactusLM.complete({ messages });
    console.log('AI Result:', result.response);
    
    // Clean up resources
    await cactusLM.destroy();
    
    // Clean the response (remove special tokens)
    let cleanedResponse = cleanResponse(result.response);
    
    // If AI response is poor but we have MLKit data, use that
    if (sceneAnalysis && (cleanedResponse.length < 10 || cleanedResponse.toLowerCase().includes('cannot'))) {
      cleanedResponse = sceneAnalysis.description;
    }
    
    // Limit to 2 sentences or 50 words max
    return limitResponse(cleanedResponse);
  } catch (error) {
    console.error('Cactus error:', error);
    throw error;
  }
}

// Check for obstacles in the path - used for continuous monitoring
// Uses MLKit for fast detection, falls back to AI if needed
export async function checkForObstacle(currentQuery: string, imagePath: string): Promise<{ hasObstacle: boolean; message: string }> {
  try {
    console.log('=== checkForObstacle called ===');
    
    const file = new File(imagePath);
    if (!file.exists) {
      throw new Error('Image file does not exist');
    }
    
    // First, use MLKit for fast obstacle detection
    console.log('Running MLKit obstacle detection...');
    const sceneAnalysis = await detectAndAnalyze(imagePath, 1920, 1080);
    
    // Only say STOP if object truly covers 85%+ of frame (very strict)
    if (!sceneAnalysis.pathClear && sceneAnalysis.mainObstacle && sceneAnalysis.mainObstacle.coversFrame) {
      const obstacle = sceneAnalysis.mainObstacle;
      const message = `Stop, ${obstacle.label} ahead.`;
      console.log('MLKit obstacle detected:', message);
      return { hasObstacle: true, message };
    }
    
    // Only warn if object is very close (1-2 steps) AND in center
    if (sceneAnalysis.objects.length > 0) {
      const closestObj = sceneAnalysis.objects.reduce((closest, obj) => 
        obj.estimatedSteps < closest.estimatedSteps ? obj : closest
      );
      // Only warn at 2 steps or less, and only if center
      if (closestObj.estimatedSteps <= 2 && closestObj.direction === 'center') {
        const message = `${closestObj.label} close ahead.`;
        console.log('MLKit caution:', message);
        return { hasObstacle: true, message };
      }
    }
    
    // Path is clear - no need for AI fallback, trust MLKit
    console.log('MLKit: Path is clear');
    return { hasObstacle: false, message: '' };
    
  } catch (error) {
    console.error('Obstacle check error:', error);
    // On error, assume safe to avoid false alarms
    return { hasObstacle: false, message: '' };
  }
}