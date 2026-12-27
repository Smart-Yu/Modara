import { tr, term } from '../i18n'
import type { Model } from './types'
import { kindsFor, category, type GameKind } from './categories'
export default function CategoryPicker({
  model,
  reclassify,
}: {
  model: Model
  reclassify: (m: Model, kind: GameKind | 'auto') => void
}) {
  const choices = kindsFor(model.workflow)
  return (
    <label className="asset-category">
      {model.workflow === 'game' ? tr('美术分类') : tr('资产分类')}
      <select
        value={model.classification ?? 'auto'}
        onChange={(e) => reclassify(model, e.target.value as GameKind | 'auto')}
      >
        <option value="auto">
          {tr('自动 ·')} {term(category({ ...model, classification: null }))}
        </option>
        {choices.map((k) => (
          <option key={k} value={k}>
            {term(k)}
          </option>
        ))}
      </select>
    </label>
  )
}
