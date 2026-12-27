import { tr } from '../i18n'
import { Box, Gamepad2, Building2, UserRound, Check } from 'lucide-react'
import { workflows, type Workflow } from '../catalog/workflows'
import './modes.css'
const icons = { general: Box, game: Gamepad2, architecture: Building2, character: UserRound }
export default function WorkflowPicker({
  mode,
  change,
}: {
  mode?: Workflow
  change: (m: Workflow) => void
}) {
  return (
    <fieldset className="mode-picker">
      <legend>{tr('工作模式')}</legend>
      <div className="mode-choices">
        {(Object.keys(workflows) as Workflow[]).map((value) => {
          const Icon = icons[value]
          return (
            <label key={value}>
              <input
                type="radio"
                name="workflow"
                value={value}
                checked={mode === value}
                onChange={() => change(value)}
                required
              />
              <Icon size={17} aria-hidden />
              {tr(workflows[value].name)}
              {mode === value && <Check size={15} aria-hidden />}
            </label>
          )
        })}
      </div>
      <p className="workflow-hint" aria-live="polite">
        {mode ? tr(workflows[mode].hint) : tr('选择适合本项目的分类方式，之后可以切换。')}
      </p>
    </fieldset>
  )
}
