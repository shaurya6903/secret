import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy, Gauge, Compass, RotateCw, Flag } from 'lucide-react';

  // --- Constants ---
const WORLD_SIZE = 5000;
const FRICTION = 0.98;
const ACCEL = 0.4; // Boosted to ensure reaching top speeds in high-friction biomes
const STEER = 0.05;
const DRIFT_FACTOR = 0.88; // Slightly more drift feel
const TRACK_POINTS = 16;
const TRACK_WIDTH = 120;
const SPEED_UNIT = 15; // km/h multiplier

type Biome = 'plains' | 'winter' | 'sand' | 'muddy';

interface BiomeSettings {
  ground: string;
  grid: string;
  obstacleColors: { tree: string; rock: string; cone: string; pothole?: string };
  carColor: string;
  aiColor: string;
  name: string;
  friction: number;
  traction: number;
  offRoadPenalty: number;
  maxSpeedKmh: number;
}

const BIOMES: Record<Biome, BiomeSettings> = {
  plains: {
    ground: '#2D5A27',
    grid: '#1e3a1a',
    obstacleColors: { tree: '#1b3d17', rock: '#475569', cone: '#FFEA00' },
    carColor: '#39FF14',
    aiColor: '#FF007F',
    name: 'Green Plains',
    friction: 0.98,
    traction: 1,
    offRoadPenalty: 0.7,
    maxSpeedKmh: 100
  },
  winter: {
    ground: '#eef2ff',
    grid: '#c7d2fe',
    obstacleColors: { tree: '#064e3b', rock: '#94a3b8', cone: '#f43f5e' },
    carColor: '#f43f5e',
    aiColor: '#3b82f6',
    name: 'Frozen Tundra',
    friction: 0.995, // Very low friction (sliding)
    traction: 0.4,   // Hard to turn
    offRoadPenalty: 0.8,
    maxSpeedKmh: 130
  },
  sand: {
    ground: '#fde047',
    grid: '#eab308',
    obstacleColors: { tree: '#166534', rock: '#a16207', cone: '#ef4444' },
    carColor: '#00E5FF',
    aiColor: '#d946ef',
    name: 'Sun Desert',
    friction: 0.96,  // Slower ground
    traction: 0.8,
    offRoadPenalty: 0.5, // 50% speed off-road
    maxSpeedKmh: 100
  },
  muddy: {
    ground: '#451a03',
    grid: '#713f12',
    obstacleColors: { tree: '#064e3b', rock: '#1a0a02', cone: '#00E5FF', pothole: '#2a1001' },
    carColor: '#FFD700',
    aiColor: '#39FF14',
    name: 'Muddy Swamp',
    friction: 0.94,  // Very slow ground
    traction: 0.6,
    offRoadPenalty: 0.6,
    maxSpeedKmh: 100
  }
};

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

interface Obstacle {
  x: number;
  y: number;
  type: 'tree' | 'rock' | 'cone' | 'pothole';
  size: number;
}

interface CarState {
  x: number;
  y: number;
  angle: number;
  v: number;
  vx: number;
  vy: number;
}

type GamePhase = 'menu' | 'difficulty' | 'countdown' | 'race' | 'crash';
type GameMode = 'free' | 'race';
type Difficulty = 'easy' | 'medium' | 'hard' | 'impossible';

const DIFFICULTY_CONFIG: Record<Difficulty, { turnSpeed: number; speedLimit: number; color: string }> = {
  easy: { turnSpeed: 0.05, speedLimit: 0.55, color: '#39FF14' },
  medium: { turnSpeed: 0.08, speedLimit: 0.75, color: '#FFEA00' },
  hard: { turnSpeed: 0.12, speedLimit: 0.85, color: '#FF6321' },
  impossible: { turnSpeed: 0.22, speedLimit: 0.95, color: '#FF007F' }
};

// --- Sound Engine ---
const createAudio = () => {
    try {
        const AudioContextClass = (window.AudioContext || (window as any).webkitAudioContext);
        if (!AudioContextClass) return null;
        const ctx = new AudioContextClass();
        const master = ctx.createGain();
        master.connect(ctx.destination);
        master.gain.value = 0.15;

        const engineOsc = ctx.createOscillator();
        const engineGain = ctx.createGain();
        engineOsc.type = 'sawtooth';
        engineOsc.connect(engineGain);
        engineGain.connect(master);
        engineGain.gain.value = 0;
        engineOsc.start();

        return {
            ctx,
            setSpeed: (v: number) => {
                const pitch = 50 + Math.abs(v) * 20;
                engineOsc.frequency.setTargetAtTime(pitch, ctx.currentTime, 0.1);
                engineGain.gain.setTargetAtTime(v > 0.1 ? 0.2 : 0, ctx.currentTime, 0.2);
            },
            beep: (freq = 440, duration = 0.1) => {
                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.connect(g);
                g.connect(master);
                osc.frequency.setValueAtTime(freq, ctx.currentTime);
                g.gain.setValueAtTime(0.5, ctx.currentTime);
                g.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + duration);
                osc.start();
                osc.stop(ctx.currentTime + duration);
            },
            engineStart: () => {
                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.type = 'sawtooth';
                osc.connect(g);
                g.connect(master);
                osc.frequency.setValueAtTime(40, ctx.currentTime);
                osc.frequency.exponentialRampToValueAtTime(100, ctx.currentTime + 0.5);
                g.gain.setValueAtTime(0.5, ctx.currentTime);
                g.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 1.0);
                osc.start();
                osc.stop(ctx.currentTime + 1.0);
            },
            stop: () => {
                engineGain.gain.value = 0;
            }
        };
    } catch (e) { return null; }
};

// --- Utilities ---
const darkenColor = (hex: string, amount = 40) => {
    const usePound = hex.startsWith('#');
    let color = usePound ? hex.slice(1) : hex;
    const num = parseInt(color, 16);
    let r = (num >> 16) - amount;
    let g = ((num >> 8) & 0x00FF) - amount;
    let b = (num & 0x0000FF) - amount;
    r = Math.max(0, r); g = Math.max(0, g); b = Math.max(0, b);
    return (usePound ? "#" : "") + (r << 16 | g << 8 | b).toString(16).padStart(6, '0');
};

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audio = useRef<ReturnType<typeof createAudio>>(null);
  const [speed, setSpeed] = useState(0);
  const [distance, setDistance] = useState(0);
  const [phase, setPhase] = useState<GamePhase>('menu');
  const [mode, setMode] = useState<GameMode>('race');
  const [biome, setBiome] = useState<Biome>(() => {
    const bios: Biome[] = ['plains', 'winter', 'sand', 'muddy'];
    return bios[Math.floor(Math.random() * bios.length)];
  });
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [countdown, setCountdown] = useState(3);
  const [laps, setLaps] = useState(0);
  const [lastCheck, setLastCheck] = useState(0);
  const driftBuffer = useRef(0);

  // Game State Refs
  const gameState = useRef({
    car: { x: 0, y: 0, angle: -Math.PI / 2, v: 0, vx: 0, vy: 0, laps: 0, lastCheck: -1 },
    ai: { x: 100, y: 0, angle: -Math.PI / 2, v: 0, vx: 0, vy: 0, targetIdx: 0, laps: 0 },
    keys: { w: false, a: false, s: false, d: false, space: false },
    obstacles: [] as Obstacle[],
    track: [] as { x: number; y: number }[],
    trails: [] as { x: number; y: number; a: number; opacity: number; color?: string }[],
    particles: [] as Particle[],
    camera: { x: 0, y: 0 },
    frame: 0,
    maxLaps: 3,
    winner: null as 'player' | 'ai' | null,
    difficulty: 'medium' as Difficulty,
    vLimit: 8,
    offRoad: false,
  });

  // Start Countdown Effect
  useEffect(() => {
    if (phase === 'countdown' && mode === 'race') {
      if (countdown > 0) {
        audio.current?.beep(400 + (3 - countdown) * 200, 0.1);
        const timer = setTimeout(() => setCountdown(c => c - 1), 1000);
        return () => clearTimeout(timer);
      } else {
        audio.current?.beep(1000, 0.3);
        setPhase('race');
      }
    } else if (phase === 'countdown' && mode === 'free') {
        setPhase('race');
    }
  }, [phase, countdown, mode]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === 'w' || k === 'arrowup') gameState.current.keys.w = true;
      if (k === 'a' || k === 'arrowleft') gameState.current.keys.a = true;
      if (k === 's' || k === 'arrowdown') gameState.current.keys.s = true;
      if (k === 'd' || k === 'arrowright') gameState.current.keys.d = true;
      if (k === ' ') {
          gameState.current.keys.space = true;
          e.preventDefault();
      }
      if (e.key === 'Escape') setPhase('menu');
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === 'w' || k === 'arrowup') gameState.current.keys.w = false;
      if (k === 'a' || k === 'arrowleft') gameState.current.keys.a = false;
      if (k === 's' || k === 'arrowdown') gameState.current.keys.s = false;
      if (k === 'd' || k === 'arrowright') gameState.current.keys.d = false;
      if (k === ' ') gameState.current.keys.space = false;
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  const generateWorld = (isRace: boolean) => {
    const points: {x: number, y: number}[] = [];
    if (isRace) {
        const radius = 1000 + Math.random() * 500;
        for (let i = 0; i < TRACK_POINTS; i++) {
            const a = (i / TRACK_POINTS) * Math.PI * 2;
            const r = radius + Math.sin(i * 1.5) * 150 + (Math.random() - 0.5) * 100;
            points.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
        }
        // Normalize
        if (points.length > 0) {
            const startX = points[0].x;
            const startY = points[0].y;
            points.forEach(p => { p.x -= startX; p.y -= startY; });
        }
    }
    
    gameState.current.track = points;
    
    const obs: Obstacle[] = [];
    const count = isRace ? 600 : 1200; // Increased count for potholes
    for (let i = 0; i < count; i++) {
        const ox = (Math.random() - 0.5) * (isRace ? WORLD_SIZE : 10000);
        const oy = (Math.random() - 0.5) * (isRace ? WORLD_SIZE : 10000);
        
        let valid = true;
        if (isRace) {
            for (const p of points) {
                const dist = Math.sqrt((ox-p.x)**2 + (oy-p.y)**2);
                if (dist < TRACK_WIDTH + 150) { valid = false; break; }
            }
        } else {
            // Keep center clear for free roam start
            if (Math.abs(ox) < 200 && Math.abs(oy) < 200) valid = false;
        }

        if (valid) {
            let type: Obstacle['type'] = ['tree', 'rock', 'cone'][Math.floor(Math.random() * 3)] as any;
            let size = 15 + Math.random() * 20;
            
            // Add potholes randomly in muddy biome
            if (biome === 'muddy' && Math.random() < 0.3) {
                type = 'pothole';
                size = 40 + Math.random() * 40;
                // Potholes can be anywhere in free roam, or near track in race
                if (isRace) {
                    // Force some potholes NEAR the track edges
                    const p = points[Math.floor(Math.random() * points.length)];
                    const angle = Math.random() * Math.PI * 2;
                    const r = TRACK_WIDTH / 2 + Math.random() * 100;
                    obs.push({ x: p.x + Math.cos(angle) * r, y: p.y + Math.sin(angle) * r, type, size });
                    continue;
                }
            }

            obs.push({ x: ox, y: oy, type, size });
        }
    }
    gameState.current.obstacles = obs;
  };

  const resetGame = (selectedMode?: GameMode, selectedDifficulty?: Difficulty) => {
    // Determine target mode and difficulty
    const targetMode = selectedMode || mode;
    const targetDiff = selectedDifficulty || difficulty;
    
    // Sync React state and Ref (for game loop access)
    setMode(targetMode);
    setDifficulty(targetDiff);
    gameState.current.difficulty = targetDiff;
    setLaps(0);
    setLastCheck(0);

    if (!audio.current) audio.current = createAudio();
    audio.current?.engineStart();
    
    generateWorld(targetMode === 'race');
    
    // Setup car and phase
    const track = gameState.current.track;
    if (targetMode === 'race' && track && track.length > 1) {
        const start = track[0];
        const next = track[1];
        const startAngle = Math.atan2(next.y - start.y, next.x - start.x);
        gameState.current.car = { x: start.x, y: start.y, angle: startAngle, v: 0, vx: 0, vy: 0, laps: 0, lastCheck: 0 };
        gameState.current.ai = { x: start.x + 40, y: start.y, angle: startAngle, v: 0, vx: 0, vy: 0, targetIdx: 1, laps: 0 };
        gameState.current.camera = { x: start.x, y: start.y };
        gameState.current.winner = null;
        setCountdown(3);
        setPhase('countdown');
    } else {
        gameState.current.car = { x: 0, y: 0, angle: -Math.PI / 2, v: 0, vx: 0, vy: 0, laps: 0, lastCheck: -1 };
        gameState.current.ai = { x: 40, y: 0, angle: -Math.PI / 2, v: 0, vx: 0, vy: 0, targetIdx: 0, laps: 0 };
        gameState.current.camera = { x: 0, y: 0 };
        setPhase('race');
    }
    
    gameState.current.trails = [];
    gameState.current.particles = [];
    setDistance(0);
  };

  useEffect(() => {
    if (phase === 'menu' || phase === 'difficulty') {
        audio.current?.setSpeed(0);
        return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number;

    const update = () => {
      const { car, ai, keys, obstacles, track, trails, camera } = gameState.current;
      const theme = BIOMES[biome];
      let currentFriction = theme.friction;
      
      // 1. Car Physics
      if (phase === 'race') {
        let currentAccel = ACCEL;
        currentFriction = theme.friction;
        let currentTraction = theme.traction;

        // Off-road detection (only in race mode)
        let offRoad = false;
        if (mode === 'race') {
            offRoad = true;
            for (let i = 0; i < track.length; i++) {
                const p1 = track[i];
                const p2 = track[(i + 1) % track.length];
                
                // Distance to line segment
                const l2 = (p1.x - p2.x)**2 + (p1.y - p2.y)**2;
                if (l2 === 0) continue;
                let t = ((car.x - p1.x) * (p2.x - p1.x) + (car.y - p1.y) * (p2.y - p1.y)) / l2;
                t = Math.max(0, Math.min(1, t));
                const dist = Math.sqrt((car.x - (p1.x + t * (p2.x - p1.x)))**2 + (car.y - (p1.y + t * (p2.y - p1.y)))**2);
                
                if (dist < TRACK_WIDTH / 2 + 30) {
                    offRoad = false;
                    break;
                }
            }
        }

        let vLimit = theme.maxSpeedKmh / SPEED_UNIT;

        if (offRoad) {
            currentAccel *= 0.6; // Less punishing acceleration drop
            vLimit *= theme.offRoadPenalty; // 50% to 80% speed capacity
            gameState.current.offRoad = true;
            
            // Desert "stuck in sand" mechanic
            if (biome === 'sand') {
                const diffLevel = ['easy', 'medium', 'hard', 'impossible'].indexOf(difficulty);
                const stuckProb = (diffLevel + 1) * 0.005;
                if (Math.random() < stuckProb && Math.abs(car.v) > 1) {
                    car.v *= 0.2; // Sudden slow down
                }
            }
        } else {
            gameState.current.offRoad = false;
        }

        if (keys.w) car.v += currentAccel;
        if (keys.s) car.v -= currentAccel * 0.8;
        
        // Final velocity limit state preserved for end of loop
        gameState.current.vLimit = vLimit;

        const currentSteer = STEER * (Math.min(Math.abs(car.v), 4) / 4) * currentTraction;
        const steerDir = car.v < 0 ? -1 : 1;
        if (keys.a) car.angle -= currentSteer * steerDir;
        if (keys.d) car.angle += currentSteer * steerDir;

        // Respawn at last checkpoint
        if (keys.space && mode === 'race') {
            const cp = track[car.lastCheck] || track[0];
            const nextIdx = (car.lastCheck + 1) % track.length;
            const next = track[nextIdx] || track[0];
            if (cp && next) {
               car.x = cp.x; car.y = cp.y;
               car.angle = Math.atan2(next.y - cp.y, next.x - cp.x);
               car.v = car.vx = car.vy = 0;
               audio.current?.engineStart();
            }
            gameState.current.keys.space = false;
        }
      }
      car.v *= currentFriction;
      
      // Strict velocity cap based on current conditions (track/offroad)
      const vLimit = gameState.current.vLimit || (theme.maxSpeedKmh / SPEED_UNIT);
      if (car.v > vLimit) car.v = vLimit;
      if (car.v < -vLimit * 0.5) car.v = -vLimit * 0.5;

      const tx = Math.cos(car.angle) * car.v;
      const ty = Math.sin(car.angle) * car.v;
      car.vx += (tx - car.vx) * (1 - DRIFT_FACTOR);
      car.vy += (ty - car.vy) * (1 - DRIFT_FACTOR);
      car.x += car.vx;
      car.y += car.vy;

      audio.current?.setSpeed(car.v);

      // AI Logic (Only in Race Mode)
      if (mode === 'race' && phase === 'race' && track.length > 0) {
        const target = track[ai.targetIdx] || track[0];
        if (target) {
            const adx = target.x - ai.x;
            const ady = target.y - ai.y;
            const distToTarget = Math.sqrt(adx*adx + ady*ady);
            
            // Smart Turning (Difficulty Based)
            const diffConfig = DIFFICULTY_CONFIG[gameState.current.difficulty];
            const targetAngle = Math.atan2(ady, adx);
            let angleDiff = targetAngle - ai.angle;
            while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
            while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
            
            ai.angle += angleDiff * diffConfig.turnSpeed * theme.traction;
            ai.v += ACCEL * 0.85;
            
            const aiLimit = (theme.maxSpeedKmh / SPEED_UNIT) * diffConfig.speedLimit;
            if (ai.v > aiLimit) ai.v = aiLimit;
            ai.v *= theme.friction;
            
            ai.x += Math.cos(ai.angle) * ai.v;
            ai.y += Math.sin(ai.angle) * ai.v;
            
            if (distToTarget < 100) {
              if (ai.targetIdx === 0) ai.laps++;
              ai.targetIdx = (ai.targetIdx + 1) % track.length;
              if (ai.laps >= gameState.current.maxLaps && !gameState.current.winner) {
                gameState.current.winner = 'ai';
                setPhase('crash');
              }
            }
        }
      }

      // Lap Detection (Player)
      if (mode === 'race' && phase === 'race' && track.length > 0) {
        track.forEach((p, i) => {
          const d = Math.sqrt((car.x - p.x)**2 + (car.y - p.y)**2);
          // Increased detection radius for high speed reliability
          if (d < 200) {
            const nextCheckpoint = (car.lastCheck + 1) % track.length;
            
            if (i === nextCheckpoint) {
                // Rewarding "Ping" with volume peak
                audio.current?.beep(600 + (i * 60), 0.15); 
                
                if (i === 0) {
                  const currLaps = car.laps + 1;
                  car.laps = currLaps;
                  setLaps(currLaps);
                  
                  if (currLaps >= gameState.current.maxLaps) {
                    gameState.current.winner = 'player';
                    audio.current?.beep(660, 0.2);
                    setTimeout(() => audio.current?.beep(880, 0.2), 150);
                    setTimeout(() => audio.current?.beep(1320, 0.4), 300);
                    setPhase('crash');
                  }
                }
                car.lastCheck = i;
                setLastCheck(i);
            }
          }
        });
      }

      // Camera
      // Camera Shake (Reduced intensity)
      const speedFactor = Math.abs(car.v) / (theme.maxSpeedKmh / SPEED_UNIT);
      const shakeX = phase === 'race' ? (Math.random() - 0.5) * speedFactor * 1.5 : 0;
      const shakeY = phase === 'race' ? (Math.random() - 0.5) * speedFactor * 1.5 : 0;
      
      camera.x += (car.x - camera.x) * 0.1;
      camera.y += (car.y - camera.y) * 0.1;

      // Distance
      if (gameState.current.frame % 10 === 0) setDistance(d => d + Math.abs(car.v) * 0.1);
      gameState.current.frame++;

      // Collisions
      for (const ob of obstacles) {
          const dx = car.x - ob.x;
          const dy = car.y - ob.y;
          const dist = Math.sqrt(dx*dx + dy*dy);
          if (dist < ob.size + 15) {
              if (ob.type === 'pothole') {
                  // Slow down significantly in potholes
                  const diffLevel = ['easy', 'medium', 'hard', 'impossible'].indexOf(difficulty);
                  const penalty = 0.5 - (diffLevel * 0.1); // Harder difficulty = more penalty
                  car.v *= Math.max(0.1, penalty);
                  // Add some mud splash particles?
                  if (gameState.current.frame % 5 === 0) {
                      gameState.current.particles.push({
                          x: car.x, y: car.y, vx: (Math.random()-0.5)*5, vy: (Math.random()-0.5)*5, life: 1, color: '#2a1001'
                      });
                  }
              } else {
                  setPhase('crash');
                  return;
              }
          }
      }

      // trailColor logic
      const isOffRoad = gameState.current.offRoad || mode === 'free';
      const landscapeColor = darkenColor(theme.ground, 30);
      const smokeColor = isOffRoad ? landscapeColor : 'rgba(200,200,200,0.4)';
      const trailColor = isOffRoad ? landscapeColor : '#111';

      if (Math.abs(car.v) > 2 && (keys.a || keys.d)) {
          driftBuffer.current = 20; // Maintain skid for 20 frames after release
          trails.push({ x: car.x, y: car.y, a: car.angle, opacity: 0.5, color: trailColor });
          // Add Smoke Particles
          for (let i = 0; i < 2; i++) {
              gameState.current.particles.push({
                  x: car.x - Math.cos(car.angle) * 15,
                  y: car.y - Math.sin(car.angle) * 15,
                  vx: (Math.random() - 0.5) * 2,
                  vy: (Math.random() - 0.5) * 2,
                  life: 1,
                  color: smokeColor
              });
          }
      } else if (driftBuffer.current > 0 && Math.abs(car.v) > 2) {
          driftBuffer.current--;
          trails.push({ x: car.x, y: car.y, a: car.angle, opacity: 0.3 * (driftBuffer.current / 20), color: trailColor });
      } else if (Math.abs(car.v) > 4) {
          // Subtle faint heat/speed lines even when not turning
          if (gameState.current.frame % 3 === 0) {
              trails.push({ x: car.x, y: car.y, a: car.angle, opacity: 0.1, color: trailColor });
          }
      }
      if (trails.length > 200) trails.shift();
      trails.forEach(t => t.opacity -= 0.005);

    gameState.current.particles = gameState.current.particles.filter(p => {
          p.x += p.vx; p.y += p.vy;
          p.life -= 0.02;
          return p.life > 0;
      });

      // --- Rendering ---
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = theme.ground;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.save();
      ctx.translate(canvas.width / 2 - camera.x + shakeX, canvas.height / 2 - camera.y + shakeY);

      // --- Landscape Texture (Swirly Lines) ---
      ctx.strokeStyle = theme.grid; ctx.lineWidth = 1;
      ctx.globalAlpha = 0.2;
      const swirlStep = 600;
      const swirlStartX = Math.floor((camera.x - canvas.width) / swirlStep) * swirlStep;
      const swirlStartY = Math.floor((camera.y - canvas.height) / swirlStep) * swirlStep;
      for (let x = swirlStartX - swirlStep; x < camera.x + canvas.width; x += swirlStep) {
          for (let y = swirlStartY - swirlStep; y < camera.y + canvas.height; y += swirlStep) {
              ctx.beginPath();
              const noise = ((x * 0.1) % 10 + (y * 0.1) % 10);
              ctx.arc(x + noise, y, 100 + noise * 5, 0, Math.PI * 1.5);
              ctx.stroke();
              ctx.beginPath();
              ctx.arc(x + 200, y + 200, 150 - noise * 2, Math.PI, Math.PI * 2.5);
              ctx.stroke();
          }
      }
      ctx.globalAlpha = 1;

      // 0. Trails (Skid Marks)
      trails.forEach(t => {
          ctx.globalAlpha = t.opacity;
          ctx.fillStyle = t.color || '#111';
          ctx.save();
          ctx.translate(t.x, t.y);
          ctx.rotate(t.a);
          ctx.fillRect(-15, -12, 30, 4); // Left mark
          ctx.fillRect(-15, 8, 30, 4);  // Right mark
          ctx.restore();
      });
      ctx.globalAlpha = 1;

      // Grid for Free Mode
      if (mode === 'free') {
          ctx.strokeStyle = theme.grid; ctx.lineWidth = 1;
          const g = 100;
          const ox = -camera.x % g; const oy = -camera.y % g;
          for (let x = ox - g; x < canvas.width + g; x += g) { ctx.beginPath(); ctx.moveTo(x + camera.x - canvas.width/2, -5000); ctx.lineTo(x + camera.x - canvas.width/2, 5000); ctx.stroke(); }
          for (let y = oy - g; y < canvas.height + g; y += g) { ctx.beginPath(); ctx.moveTo(-5000, y + camera.y - canvas.height/2); ctx.lineTo(5000, y + camera.y - canvas.height/2); ctx.stroke(); }
      }

      // Track Road
      if (mode === 'race') {
        // Grainy Texture for asphalt
        ctx.fillStyle = '#222';
        ctx.strokeStyle = '#fff'; ctx.lineWidth = TRACK_WIDTH + 20;
        ctx.lineJoin = ctx.lineCap = 'round';
        ctx.beginPath(); track.forEach((p, i) => i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)); ctx.closePath(); ctx.stroke();
        
        // Red Curbs (Sketchy/Dashed)
        ctx.strokeStyle = '#f00'; ctx.lineWidth = TRACK_WIDTH + 20;
        ctx.setLineDash([30, 50]); ctx.stroke(); ctx.setLineDash([]);

        // Asphalt
        ctx.strokeStyle = '#282828'; ctx.lineWidth = TRACK_WIDTH;
        ctx.beginPath(); track.forEach((p, i) => i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)); ctx.closePath(); ctx.stroke();

        // Center Line
        ctx.strokeStyle = 'rgba(255,255,255,0.2)'; ctx.lineWidth = 3; ctx.setLineDash([40, 40]); ctx.stroke(); ctx.setLineDash([]);

        // Finish Line
        const p1 = track[0]; const p2 = track[1];
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x) + Math.PI/2;
        ctx.save(); ctx.translate(p1.x, p1.y); ctx.rotate(angle);
        ctx.fillStyle = '#fff'; ctx.fillRect(-TRACK_WIDTH/2, -10, TRACK_WIDTH, 20);
        ctx.fillStyle = '#000'; for(let i=0; i<TRACK_WIDTH/10; i+=2) ctx.fillRect(-TRACK_WIDTH/2 + i*10, -10, 10, 10);
        ctx.restore();

        // Checkpoint Gates
        track.forEach((p, i) => {
            if (i === 0) return; // Skip finish
            ctx.save();
            ctx.translate(p.x, p.y);
            const next = track[(i + 1) % track.length];
            if (next) {
                ctx.rotate(Math.atan2(next.y - p.y, next.x - p.x) + Math.PI/2);
                
                // Checkpoint color based on if passed (resets every lap)
                const passed = car.lastCheck >= i;
                ctx.fillStyle = passed ? 'rgba(57,255,20,0.5)' : 'rgba(255,255,255,0.2)';
                ctx.fillRect(-TRACK_WIDTH/2, -5, TRACK_WIDTH, 10);
                
                // Pillars
                ctx.fillStyle = '#333';
                ctx.fillRect(-TRACK_WIDTH/2 - 10, -15, 10, 30);
                ctx.fillRect(TRACK_WIDTH/2, -15, 10, 30);
            }
            ctx.restore();
        });
      }

      obstacles.forEach(ob => {
          if (Math.abs(ob.x - camera.x) > canvas.width || Math.abs(ob.y - camera.y) > canvas.height) return;
          ctx.fillStyle = theme.obstacleColors[ob.type];
          ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
          ctx.beginPath();
          if (ob.type === 'cone') { 
              ctx.moveTo(ob.x, ob.y - ob.size); 
              ctx.lineTo(ob.x - ob.size/2, ob.y + ob.size/2); 
              ctx.lineTo(ob.x + ob.size/2, ob.y + ob.size/2); 
              ctx.fill(); ctx.stroke();
          }
          else if (ob.type === 'pothole') {
              ctx.ellipse(ob.x, ob.y, ob.size, ob.size * 0.6, 0, 0, Math.PI * 2);
              ctx.fill();
              ctx.strokeStyle = 'rgba(0,0,0,0.3)'; ctx.stroke();
          }
          else { 
              ctx.arc(ob.x, ob.y, ob.size, 0, Math.PI * 2); 
              ctx.fill(); ctx.stroke();
          }
      });

      // Particles
      gameState.current.particles.forEach(p => {
          ctx.fillStyle = p.color;
          ctx.globalAlpha = p.life;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5 + (1 - p.life) * 20, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
      });

      const drawCar = (c: any, color: string) => {
        ctx.save();
        ctx.translate(c.x, c.y);
        
        // Dynamic Tilt based on turning and velocity
        const tiltFactor = (keys.a ? -1 : keys.d ? 1 : 0) * (Math.abs(c.v) / (theme.maxSpeedKmh / SPEED_UNIT)) * 0.15;
        ctx.rotate(c.angle + tiltFactor);
        
        // Shadow (follows tilt slightly)
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        ctx.beginPath();
        // Safe rectangle fallback for older browsers
        ctx.rect(-20, -14, 40, 28);
        ctx.fill();

        const layers = 12; // More layers for "meaty" feel
        for (let i = 0; i < layers; i++) {
          ctx.save();
          // Precise 3D stacking with perspective offset
          const layerOffset = -i * 1.0;
          ctx.translate(0, layerOffset);
          
          if (i < 2) { 
            // Tires (Chunkier)
            ctx.fillStyle = '#111';
            // Front Tires
            ctx.fillRect(8, -14, 8, 6); ctx.fillRect(8, 8, 8, 6);
            // Rear Tires
            ctx.fillRect(-16, -14, 8, 6); ctx.fillRect(-16, 8, 8, 6);
            // Chassis
            ctx.fillStyle = '#0a0a0a';
            ctx.fillRect(-12, -10, 24, 20);
          }
          else if (i < 8) {
            // Main Body
            ctx.fillStyle = color;
            ctx.strokeStyle = '#000';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.rect(-18, -12, 36, 24);
            ctx.fill();
            ctx.stroke();

            // Side Mirrors (only on mid layers)
            if (i === 6) {
                ctx.fillStyle = color;
                ctx.fillRect(4, -15, 3, 4);
                ctx.fillRect(4, 11, 3, 4);
            }

            // Spoiler (only on mid layers at the back)
            if (i >= 5 && i <= 8) {
                ctx.fillStyle = '#111';
                ctx.fillRect(-18, -10, 2, 20); // Pillars
                if (i === 8) {
                    ctx.fillStyle = color;
                    ctx.fillRect(-20, -12, 4, 24); // Wing
                }
            }
          }
          else {
            // Cabin & Roof
            const isRoof = i === layers - 1;
            ctx.fillStyle = isRoof ? color : '#1a1a1a';
            ctx.beginPath();
            // Tapered cabin
            ctx.roundRect(-10, -10, 20, 20, 4);
            ctx.fill();
            
            // Pillars
            if (i >= 8 && i < layers - 1) {
                ctx.fillStyle = color;
                ctx.fillRect(-10, -10, 2, 2); ctx.fillRect(-10, 8, 2, 2);
                ctx.fillRect(8, -10, 2, 2); ctx.fillRect(8, 8, 2, 2);
            }
            
            if (i >= 8 && i < layers - 1) {
                // Windshield & Windows
                ctx.fillStyle = '#3bc';
                ctx.globalAlpha = 0.4;
                // Front window
                ctx.fillRect(6, -8, 4, 16);
                // Side windows
                ctx.fillRect(-8, -9, 14, 2);
                ctx.fillRect(-8, 7, 14, 2);
                ctx.globalAlpha = 1;
            }
          }
          
          // Headlights & Tail Lights
          if (i === 5) {
              // High-intensity headlights
              ctx.fillStyle = '#fff';
              ctx.shadowBlur = 10; ctx.shadowColor = '#fff';
              ctx.fillRect(16, -10, 3, 6); ctx.fillRect(16, 4, 3, 6);
              ctx.shadowBlur = 0;
              
              // Brake lights
              ctx.fillStyle = '#f00';
              ctx.fillRect(-19, -9, 2, 5); ctx.fillRect(-19, 4, 2, 5);
          }
          
          ctx.restore();
        }
        ctx.restore();
      };

      if (mode === 'race') drawCar(ai, theme.aiColor);
      drawCar(car, theme.carColor);

      ctx.restore();

      // --- Minimap ---
      if (mode === 'race') {
        const ms = 150;
        const mp = 20;
        ctx.save();
        ctx.translate(canvas.width - ms - mp, mp);
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        // @ts-ignore
        if (ctx.roundRect) ctx.roundRect(0, 0, ms, ms, 10); else ctx.rect(0, 0, ms, ms);
        ctx.fill();
        ctx.stroke();

        // Scale track to minimap
        const pad = 20;
        const drawW = ms - pad*2;
        const drawH = ms - pad*2;
        
        // Find bounds
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        track.forEach(p => {
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        });
        const tW = maxX - minX || 1; const tH = maxY - minY || 1;
        const scale = Math.min(drawW / tW, drawH / tH);
        
        const toMap = (x: number, y: number) => ({
          x: pad + (x - minX) * scale,
          y: pad + (y - minY) * scale
        });

        // Draw Path
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        track.forEach((p, i) => {
          const m = toMap(p.x, p.y);
          if (i === 0) ctx.moveTo(m.x, m.y); else ctx.lineTo(m.x, m.y);
        });
        ctx.closePath();
        ctx.stroke();

        // Draw Finish
        const startPos = toMap(track[0].x, track[0].y);
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(startPos.x, startPos.y, 4, 0, Math.PI*2); ctx.fill();

        // Draw Cars
        const cp = toMap(car.x, car.y);
        ctx.fillStyle = theme.carColor;
        ctx.beginPath(); ctx.arc(cp.x, cp.y, 5, 0, Math.PI*2); ctx.fill();
        
        const ap = toMap(ai.x, ai.y);
        ctx.fillStyle = theme.aiColor;
        ctx.beginPath(); ctx.arc(ap.x, ap.y, 4, 0, Math.PI*2); ctx.fill();

        ctx.restore();
      }

      animationFrameId = requestAnimationFrame(update);
    };

    const handleResize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
    window.addEventListener('resize', handleResize); handleResize(); update();
    return () => { cancelAnimationFrame(animationFrameId); window.removeEventListener('resize', handleResize); };
  }, [phase, biome, mode]);

  return (
    <div className="relative w-full h-screen bg-[#1a1a1a] overflow-hidden font-vibrant text-white selection:bg-hot-pink/30 text-selection-none">
      <canvas ref={canvasRef} className="absolute inset-0 block touch-none" />

      {/* Countdown UI */}
      <AnimatePresence>
        {phase === 'countdown' && (
          <motion.div 
            initial={{ backgroundColor: 'rgba(0,0,0,0)' }}
            animate={{ backgroundColor: 'rgba(0,0,0,0.3)' }}
            className="absolute inset-0 flex items-center justify-center z-[100] pointer-events-none backdrop-blur-sm"
          >
            <motion.div
              key={countdown}
              initial={{ scale: 3, opacity: 0, rotate: -20 }}
              animate={{ scale: 1, opacity: 1, rotate: 0 }}
              exit={{ scale: 0.2, opacity: 0, rotate: 20 }}
              className="text-white font-black italic select-none"
            >
              <span className="text-[240px] drop-shadow-[20px_20px_0_#FF007F] leading-none">
                {countdown > 0 ? countdown : 'GO!'}
              </span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* HUD Controls */}
      {phase === 'race' && (
        <div className="absolute top-10 left-10 flex flex-col gap-4 pointer-events-none">
          <div className="bg-electric-blue text-black px-6 py-4 rounded-2xl border-4 border-black shadow-[8px_8px_0_0_#000]"><span className="text-[10px] font-black uppercase tracking-widest block mb-1">SCORE</span><span className="text-3xl font-black">{Math.floor(distance)}m</span></div>
          <div className="bg-sun-yellow text-black px-6 py-4 rounded-2xl border-4 border-black shadow-[8px_8px_0_0_#000]"><span className="text-[10px] font-black uppercase tracking-widest block mb-1">MODE</span><span className="text-xl font-black uppercase text-center w-full">{mode === 'race' ? `${difficulty} race` : mode}</span></div>
          {mode === 'race' && (
             <>
               <div className="bg-white text-black px-6 py-4 rounded-2xl border-4 border-black shadow-[8px_8px_0_0_#000]">
                 <span className="text-[10px] font-black uppercase tracking-widest block mb-1">LAP</span>
                 <span className="text-2xl font-black uppercase">{Math.min(laps + 1, gameState.current.maxLaps)} / {gameState.current.maxLaps}</span>
               </div>
               <div className="bg-hot-pink text-white px-6 py-4 rounded-2xl border-4 border-black shadow-[8px_8px_0_0_#000]">
                 <span className="text-[10px] font-black uppercase tracking-widest block mb-1">NEXT GATE</span>
                 <span className="text-2xl font-black uppercase">{lastCheck + 1 < gameState.current.track.length ? (lastCheck + 1) : 'FINISH'}</span>
               </div>
             </>
          )}
        </div>
      )}

      {/* Speedometer */}
      {phase === 'race' && (
        <div className="absolute bottom-10 left-10 w-44 h-44 bg-black/80 rounded-full border-8 border-neon-green flex flex-col items-center justify-center shadow-[0_0_50px_rgba(57,255,20,0.3)]">
          <span className="text-6xl font-black text-neon-green italic leading-none">{Math.round(Math.abs(gameState.current.car.v * SPEED_UNIT))}</span>
          <span className="text-[12px] font-black text-white/50 tracking-widest">KPH</span>
        </div>
      )}

      {/* Driving Hint */}
      {phase === 'race' && (
        <div className="absolute bottom-10 inset-x-0 flex justify-center pointer-events-none">
          <div className="bg-white text-black px-8 py-4 rounded-full border-4 border-black shadow-[8px_8px_0_0_#FF007F] font-black text-sm uppercase flex items-center gap-6">
            <span>WASD TO DRIVE</span>
            <div className="w-px h-6 bg-black/20" />
            <span>SPACE TO RESPAWN</span>
            <div className="w-px h-6 bg-black/20" />
            <span className="text-hot-pink">ESC FOR MENU</span>
          </div>
        </div>
      )}

      {/* Main Menu */}
      <AnimatePresence>
        {phase === 'menu' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="absolute inset-0 flex items-center justify-center bg-black/95 z-50 overflow-y-auto py-10">
            <div className="max-w-xl w-full text-center space-y-12 p-8">
              <motion.div animate={{ rotate: [0, -2, 2, 0] }} transition={{ repeat: Infinity, duration: 4 }}>
                <h1 className="text-8xl font-black tracking-tighter text-white drop-shadow-[8px_8px_0_#FF007F] italic leading-none">MICRO<br/>RACER</h1>
                <p className="text-neon-green font-black uppercase tracking-[0.4em] text-xs mt-4">High Performance • Low Poly • 13KB</p>
              </motion.div>

              <div className="grid grid-cols-2 gap-6">
                <button onClick={() => resetGame('free')} className={`p-8 rounded-3xl border-4 border-black transition-all ${mode === 'free' ? 'bg-electric-blue text-black scale-105 shadow-[12px_12px_0_0_#000]' : 'bg-black text-white hover:bg-white/10'}`}>
                   <Compass className="w-10 h-10 mx-auto mb-4" />
                   <h3 className="text-2xl font-black uppercase">Free Roam</h3>
                   <p className="text-[10px] font-bold opacity-70">Infinite Exploration</p>
                </button>
                <button onClick={() => setPhase('difficulty')} className={`p-8 rounded-3xl border-4 border-black transition-all ${mode === 'race' ? 'bg-hot-pink text-black scale-105 shadow-[12px_12px_0_0_#000]' : 'bg-black text-white hover:bg-white/10'}`}>
                   <Trophy className="w-10 h-10 mx-auto mb-4" />
                   <h3 className="text-2xl font-black uppercase">Race Track</h3>
                   <p className="text-[10px] font-bold opacity-70">Vs AI Rival</p>
                </button>
              </div>

              <div className="space-y-4">
                <span className="text-[10px] font-black uppercase tracking-[0.3em] text-white/40">Vehicle & Biome Customization</span>
                <div className="flex justify-center gap-3 flex-wrap">
                  {(Object.keys(BIOMES) as Biome[]).map(b => (
                    <button key={b} onClick={() => setBiome(b)} className={`px-4 py-3 rounded-xl border-2 border-black font-black text-xs uppercase transition-all ${biome === b ? 'bg-white text-black scale-110 shadow-[6px_6px_0_0_#FFEA00]' : 'bg-black text-white hover:bg-white/10'}`}>{b}</button>
                  ))}
                  <button onClick={() => setBiome(['plains','winter','sand','muddy'][Math.floor(Math.random()*4)] as Biome)} className="bg-sun-yellow text-black p-3 rounded-xl border-2 border-black"><RotateCw className="w-5 h-5"/></button>
                </div>
              </div>

              <button 
                onClick={() => {
                  if (mode === 'race') {
                    setPhase('difficulty');
                  } else {
                    resetGame('free');
                  }
                }} 
                className="w-full py-8 bg-neon-green hover:scale-[1.03] active:scale-95 transition-all rounded-3xl font-black text-4xl text-black border-4 border-black shadow-[12px_12px_0_0_#FF007F] uppercase group"
              >
                <div className="flex items-center justify-center gap-4">
                  <Flag className="w-10 h-10 group-hover:rotate-12 transition-transform" />
                  <span>IGNITION</span>
                  <Flag className="w-10 h-10 -scale-x-100 group-hover:-rotate-12 transition-transform" />
                </div>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Difficulty Selection */}
      <AnimatePresence>
        {phase === 'difficulty' && (
          <motion.div 
            initial={{ opacity: 0 }} 
            animate={{ opacity: 1 }} 
            exit={{ opacity: 0 }}
            className="absolute inset-0 flex items-center justify-center bg-black/95 z-[200] overflow-y-auto py-10"
          >
            <div className="max-w-xl w-full text-center space-y-12 p-8">
              <motion.div animate={{ scale: [1, 1.05, 1] }} transition={{ repeat: Infinity, duration: 2 }}>
                <h1 className="text-6xl font-black tracking-tighter text-white drop-shadow-[6px_6px_0_#FFEA00] italic leading-none">CHOOSE YOUR STAKES</h1>
                <p className="text-electric-blue font-black uppercase tracking-[0.4em] text-xs mt-4">Select AI Rival Difficulty</p>
              </motion.div>

              <div className="grid grid-cols-1 gap-4">
                {(Object.keys(DIFFICULTY_CONFIG) as Difficulty[]).map(d => (
                  <button 
                    key={d} 
                    onClick={() => resetGame('race', d)}
                    className="group relative h-24 overflow-hidden rounded-2xl border-4 border-black transition-all hover:scale-[1.02] active:scale-95 shadow-[8px_8px_0_0_#000]"
                    style={{ backgroundColor: DIFFICULTY_CONFIG[d].color }}
                  >
                    <div className="absolute inset-0 bg-black opacity-0 group-hover:opacity-10 transition-opacity" />
                    <div className="flex items-center justify-between px-8 h-full">
                      <div className="text-left">
                        <h3 className="text-3xl font-black uppercase text-black leading-none">{d}</h3>
                        <p className="text-[10px] font-bold text-black opacity-60 uppercase tracking-widest mt-1">
                          Accuracy: {Math.floor(DIFFICULTY_CONFIG[d].turnSpeed * 1000)} • Speed: {Math.floor(DIFFICULTY_CONFIG[d].speedLimit * 100)}%
                        </p>
                      </div>
                      <Trophy className="w-10 h-10 text-black opacity-20 group-hover:opacity-100 transition-opacity" />
                    </div>
                  </button>
                ))}
              </div>

              <button 
                onClick={() => setPhase('menu')} 
                className="text-white/40 font-black uppercase text-xs tracking-widest hover:text-white transition-colors underline underline-offset-8"
              >
                Back to Menu
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Crash Overlay */}
      <AnimatePresence>
        {phase === 'crash' && (
          <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="absolute inset-0 flex items-center justify-center bg-black/90 backdrop-blur-xl z-[60]">
            <div className="text-center space-y-8 p-12 bg-black border-8 border-hot-pink rounded-[40px] shadow-[0_0_100px_rgba(255,0,127,0.5)]">
              <h1 className="text-7xl font-black italic text-white drop-shadow-[5px_5px_0_#FF007F]">
                {gameState.current.winner === 'player' ? 'VICTORY!' : gameState.current.winner === 'ai' ? 'DEFEAT' : 'WRECKED!'}
              </h1>
              <div className="text-4xl font-black text-electric-blue">
                {gameState.current.winner ? `Completed ${gameState.current.maxLaps} Laps` : `${Math.floor(distance)} METERS`}
              </div>
              <button onClick={() => resetGame()} className="w-full py-6 bg-white text-black rounded-2xl font-black text-2xl border-4 border-black shadow-[8px_8px_0_0_#FFEA00]">RETRY</button>
              <button onClick={() => setPhase('menu')} className="block mx-auto text-white/40 font-black uppercase text-xs tracking-widest hover:text-white">Main Menu</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
