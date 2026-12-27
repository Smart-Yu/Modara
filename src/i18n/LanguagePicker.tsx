import { useState } from 'react'
import { Languages, ChevronDown } from 'lucide-react'
import { changeLanguage, tr, useLanguage } from './index'
import { syncLanguage } from './native'
import './language.css'

export default function LanguagePicker({
  compact = false,
  disabled = false,
}: {
  compact?: boolean
  disabled?: boolean
}) {
  const language = useLanguage()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  async function select(value: string) {
    if (disabled || pending || (value !== 'en' && value !== 'zh-CN')) return
    setPending(true)
    setError(false)
    try {
      await changeLanguage(value, syncLanguage)
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <label className={'language-picker' + (compact ? ' compact' : '')} title={tr('切换语言')}>
      <Languages size={17} aria-hidden="true" />
      {!compact && (
        <>
          <span>{tr('语言')}</span>
          <small>{language === 'en' ? 'English' : '简体中文'}</small>
          <ChevronDown size={14} aria-hidden="true" />
        </>
      )}
      <select
        aria-label={tr('语言')}
        value={language}
        disabled={pending || disabled}
        onChange={(e) => void select(e.currentTarget.value)}
      >
        <option value="zh-CN" lang="zh-CN">
          简体中文
        </option>
        <option value="en" lang="en">
          English
        </option>
      </select>
      {error && (
        <span className="language-error" role="alert">
          {tr('无法切换语言，请重试。')}
        </span>
      )}
    </label>
  )
}
