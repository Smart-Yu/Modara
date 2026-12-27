import { tr, language } from '../i18n'
import { AnimationMixer, LoopOnce } from 'three'

export function formatTime(value) {
  const deciseconds = Math.round(value * 10)
  return Math.floor(deciseconds / 600) + ':' + ((deciseconds % 600) / 10).toFixed(1).padStart(4, '0')
}
export function playableClips(root) {
  return (root.animations ?? []).filter(
    (clip) =>
      Number.isFinite(clip.duration) &&
      clip.duration > 0 &&
      clip.tracks.some((track) => track.times.length > 0),
  )
}
// A single clock drives preview playback, pause and frame-accurate scrubbing.
export function animationController(root, invalidate = () => {}) {
  const mixer = new AnimationMixer(root)
  const source = playableClips(root)
  const clips = source.map((clip, i) => ({
    get name() {
      return clip.name.trim() || (language() === 'en' ? 'Clip' : tr('动作')) + ' ' + (i + 1)
    },
    duration: clip.duration,
  }))
  let selected = 0,
    elapsed = 0,
    playing = false,
    speed = 1,
    repeat = true,
    action
  let observer
  function notify() {
    observer?.(elapsed, playing)
  }
  function sample(t) {
    if (!action) return
    elapsed = Math.max(0, Math.min(t, source[selected].duration))
    action.time = elapsed
    action.paused = true
    mixer.update(0)
    invalidate()
    notify()
  }
  function select(i) {
    if (!source[i]) return
    selected = i
    action?.stop()
    action = mixer.clipAction(source[i]).reset().setLoop(LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    sample(0)
  }
  select(0)
  return {
    clips,
    select,
    watch(fn) {
      observer = fn
      notify()
      return () => {
        observer = undefined
      }
    },
    seek(t) {
      if (Number.isFinite(t)) sample(t)
    },
    speed(value) {
      if (value > 0 && value <= 8) speed = value
    },
    loop(enabled) {
      repeat = enabled
    },
    time: () => elapsed,
    playing: () => playing,
    play(enabled) {
      if (!source.length) return
      playing = enabled
      if (playing && elapsed >= source[selected].duration) sample(0)
      invalidate()
      notify()
    },
    update(dt) {
      if (!playing) return
      const duration = source[selected].duration
      let t = elapsed + dt * speed
      if (t >= duration) {
        if (repeat) t %= duration
        else {
          playing = false
          t = duration
        }
      }
      sample(t)
    },
    dispose() {
      playing = false
      observer = undefined
      mixer.stopAllAction()
      mixer.uncacheRoot(root)
    },
  }
}
