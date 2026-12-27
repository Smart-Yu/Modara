import { tr } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { Play, Pause, Repeat2 } from 'lucide-react'
import { formatTime } from './motion'
import type { mountModel } from './renderer'
type Motion = ReturnType<typeof mountModel>['motion']
export default function Player({ motion }: { motion: Motion }) {
  const [index, choose] = useState(0)
  const [loop, repeat] = useState(true)
  const [playing, play] = useState(false)
  const slider = useRef<HTMLInputElement>(null)
  const text = useRef<HTMLOutputElement>(null)
  const { duration } = motion.clips[index]
  useEffect(
    () =>
      motion.watch((t: number, running: boolean) => {
        if (slider.current) slider.current.value = String(t)
        if (text.current) text.current.value = formatTime(t)
        play(running)
      }),
    [motion],
  )
  return (
    <div className="fv-player" role="group" aria-label={tr('模型自带动作')}>
      <button
        type="button"
        className="fv-play"
        aria-label={playing ? tr('暂停动作') : tr('播放动作')}
        title={playing ? tr('暂停动作') : tr('播放动作')}
        onClick={() => motion.play(!playing)}
      >
        {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
      </button>
      <select
        aria-label={tr('动作片段')}
        title={motion.clips[index].name}
        value={index}
        onChange={(e) => {
          const i = Number(e.target.value)
          choose(i)
          motion.select(i)
          motion.play(true)
        }}
      >
        {motion.clips.map((clip: { name: string }, i: number) => (
          <option key={i} value={i}>
            {clip.name}
          </option>
        ))}
      </select>
      <output ref={text} aria-live="off">
        {formatTime(0)}
      </output>
      <input
        ref={slider}
        type="range"
        aria-label={tr('动作进度')}
        min="0"
        max={duration}
        step="0.001"
        defaultValue={0}
        onChange={(e) => motion.seek(Number(e.target.value))}
      />
      <span>{formatTime(duration)}</span>
      <select
        className="fv-speed"
        aria-label={tr('播放速度')}
        defaultValue="1"
        onChange={(e) => motion.speed(Number(e.target.value))}
      >
        {[0.25, 0.5, 1, 1.5, 2].map((s) => (
          <option key={s} value={s}>
            {s}×
          </option>
        ))}
      </select>
      <button
        aria-label={tr('循环播放')}
        title={tr('循环播放')}
        aria-pressed={loop}
        onClick={() => {
          motion.loop(!loop)
          repeat(!loop)
        }}
      >
        <Repeat2 size={16} />
      </button>
    </div>
  )
}
