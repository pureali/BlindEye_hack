// MLKit Object Detection helper for spatial analysis
import {
  loadDefaultModel,
  detectObjects as mlkitDetectObjects,
  isLoaded,
  type RNMLKitObjectDetectionObject,
  type RNMLKitLabel,
} from '@infinitered/react-native-mlkit-object-detection';

export interface DetectedObjectInfo {
  label: string;
  confidence: number;
  direction: 'left' | 'center' | 'right';
  distance: 'very close' | 'close' | 'medium' | 'far';
  estimatedSteps: number;
  angleOffset: number; // Degrees from center (-60 to +60, negative = left, positive = right)
  coversFrame: boolean; // True if object fills most of the frame (real obstacle)
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface SceneAnalysis {
  objects: DetectedObjectInfo[];
  pathClear: boolean;
  mainObstacle?: DetectedObjectInfo;
  suggestedDirection: 'left' | 'straight' | 'right';
  description: string;
}

const DEFAULT_MODEL_NAME = 'default';

// Initialize the default MLKit object detector
export async function initializeObjectDetector(): Promise<boolean> {
  try {
    if (isLoaded(DEFAULT_MODEL_NAME)) {
      console.log('MLKit Object Detector already loaded');
      return true;
    }
    
    console.log('Initializing MLKit Object Detector...');
    await loadDefaultModel({
      shouldEnableClassification: true,
      shouldEnableMultipleObjects: true,
      detectorMode: 'singleImage',
    });
    console.log('MLKit Object Detector loaded successfully');
    return true;
  } catch (error) {
    console.error('Failed to initialize MLKit:', error);
    return false;
  }
}

// Determine direction based on object's horizontal position in frame
function getDirection(centerX: number, imageWidth: number): 'left' | 'center' | 'right' {
  const relativeX = centerX / imageWidth;
  if (relativeX < 0.33) return 'left';
  if (relativeX > 0.67) return 'right';
  return 'center';
}

// Estimate distance based on object size in frame (larger = closer)
function estimateDistance(
  objectHeight: number,
  objectWidth: number,
  imageHeight: number,
  imageWidth: number,
  bottomY: number
): { distance: 'very close' | 'close' | 'medium' | 'far'; steps: number; coversFrame: boolean } {
  // Use combination of object size and vertical position
  const relativeHeight = objectHeight / imageHeight;
  const relativeWidth = objectWidth / imageWidth;
  const relativeArea = (relativeHeight * relativeWidth); // How much of frame is covered
  const bottomPosition = bottomY / imageHeight; // How low in frame (closer to bottom = closer)
  
  // Object covers 85%+ of frame AND at bottom = truly blocking (very strict)
  // Must be both large AND close to bottom of frame to be considered blocking
  const coversFrame = relativeArea > 0.85 && bottomPosition > 0.85;
  
  // Distance estimation - be conservative
  if (coversFrame) return { distance: 'very close', steps: 1, coversFrame };
  if (relativeArea > 0.6 && bottomPosition > 0.8) return { distance: 'close', steps: 2, coversFrame };
  if (relativeArea > 0.4 && bottomPosition > 0.7) return { distance: 'medium', steps: 4, coversFrame };
  if (relativeArea > 0.2) return { distance: 'medium', steps: 6, coversFrame };
  return { distance: 'far', steps: 10, coversFrame };
}

// Analyze detected objects for navigation
function analyzeObject(
  obj: RNMLKitObjectDetectionObject,
  imageWidth: number,
  imageHeight: number
): DetectedObjectInfo {
  const frame = obj.frame;
  const x = frame.origin.x;
  const y = frame.origin.y;
  // size is RNMLKitPoint where x = width, y = height
  const width = frame.size.x;
  const height = frame.size.y;
  
  const centerX = x + width / 2;
  const bottomY = y + height;
  
  const direction = getDirection(centerX, imageWidth);
  const { distance, steps, coversFrame } = estimateDistance(height, width, imageHeight, imageWidth, bottomY);
  
  // Calculate angle offset from center
  // Assuming ~60 degree field of view on each side (120 total)
  // centerX at 0 = -60 degrees, centerX at imageWidth = +60 degrees
  const relativeX = centerX / imageWidth; // 0 to 1
  const angleOffset = Math.round((relativeX - 0.5) * 120); // -60 to +60 degrees
  
  // Get best label
  let label = 'object';
  let confidence = 0;
  if (obj.labels && obj.labels.length > 0) {
    const bestLabel = obj.labels.reduce((best: RNMLKitLabel, current: RNMLKitLabel) => 
      current.confidence > best.confidence ? current : best
    );
    label = bestLabel.text || 'object';
    confidence = bestLabel.confidence;
  }
  
  return {
    label,
    confidence,
    direction,
    distance,
    estimatedSteps: steps,
    angleOffset,
    coversFrame,
    boundingBox: { x, y, width, height },
  };
}

// Detect objects in image and analyze for navigation
export async function detectAndAnalyze(
  imagePath: string,
  imageWidth: number = 1920,
  imageHeight: number = 1080
): Promise<SceneAnalysis> {
  const objects: DetectedObjectInfo[] = [];
  let pathClear = true;
  let mainObstacle: DetectedObjectInfo | undefined;
  let suggestedDirection: 'left' | 'straight' | 'right' = 'straight';
  
  try {
    // Initialize if needed
    const initialized = await initializeObjectDetector();
    
    if (initialized) {
      console.log('Running MLKit object detection on:', imagePath);
      const detectedObjects = await mlkitDetectObjects(DEFAULT_MODEL_NAME, imagePath);
      console.log('MLKit detected', detectedObjects.length, 'objects');
      
      // Analyze each detected object
      for (const obj of detectedObjects) {
        const analyzed = analyzeObject(obj, imageWidth, imageHeight);
        objects.push(analyzed);
        
        // Only mark as obstacle if object COVERS most of the frame (real blocking obstacle)
        // Small objects in view are just caution, not obstacles
        if (analyzed.coversFrame && analyzed.direction === 'center' && 
            (analyzed.distance === 'very close' || analyzed.distance === 'close')) {
          pathClear = false;
          if (!mainObstacle || analyzed.estimatedSteps < mainObstacle.estimatedSteps) {
            mainObstacle = analyzed;
          }
        }
      }
      
      // Determine suggested direction if path is blocked
      if (!pathClear && mainObstacle) {
        // Count objects on each side
        const leftObjects = objects.filter(o => o.direction === 'left' && o.estimatedSteps < 5);
        const rightObjects = objects.filter(o => o.direction === 'right' && o.estimatedSteps < 5);
        
        // Suggest going to the side with fewer obstacles
        if (leftObjects.length < rightObjects.length) {
          suggestedDirection = 'left';
        } else if (rightObjects.length < leftObjects.length) {
          suggestedDirection = 'right';
        } else {
          // If equal, prefer right (common convention)
          suggestedDirection = 'right';
        }
      }
    }
  } catch (error) {
    console.error('MLKit detection error:', error);
  }
  
  // Generate description
  let description = '';
  if (objects.length === 0) {
    description = 'No objects detected in view.';
  } else if (pathClear) {
    // Find closest object for caution message
    const closestObj = objects.reduce((closest, obj) => 
      obj.estimatedSteps < closest.estimatedSteps ? obj : closest
    );
    if (closestObj.estimatedSteps <= 3) {
      // Very close but not blocking - warn user
      description = `Careful, approaching ${closestObj.label} ${closestObj.direction}, ${closestObj.estimatedSteps} steps.`;
    } else if (closestObj.estimatedSteps <= 6) {
      description = `${closestObj.label} detected ${closestObj.direction}, about ${closestObj.estimatedSteps} steps away.`;
    } else {
      description = `Path is clear. ${objects.length} object(s) in view.`;
    }
  } else if (mainObstacle) {
    // Only say STOP when object is truly blocking (covers 70-80% of frame)
    description = `Stop! ${mainObstacle.label} blocking path, go ${suggestedDirection}.`;
  }
  
  return {
    objects,
    pathClear,
    mainObstacle,
    suggestedDirection,
    description,
  };
}

// Format scene analysis for AI prompt
export function formatSceneForAI(analysis: SceneAnalysis): string {
  if (analysis.objects.length === 0) {
    return 'SCENE: No objects detected by MLKit.';
  }
  
  const objectDescriptions = analysis.objects
    .slice(0, 5) // Limit to 5 most relevant
    .map(obj => {
      const angleDir = obj.angleOffset < 0 ? 'left' : obj.angleOffset > 0 ? 'right' : 'straight';
      const absAngle = Math.abs(obj.angleOffset);
      return `- ${obj.label}: ${obj.direction}, ${obj.estimatedSteps} steps, ${absAngle}° ${angleDir}`;
    })
    .join('\n');
  
  return `DETECTED OBJECTS (from MLKit):
${objectDescriptions}

PATH STATUS: ${analysis.pathClear ? 'Clear' : 'Blocked'}
${analysis.mainObstacle ? `MAIN OBSTACLE: ${analysis.mainObstacle.label} center, ${analysis.mainObstacle.estimatedSteps} steps` : ''}
SUGGESTED DIRECTION: ${analysis.suggestedDirection}`;
}
