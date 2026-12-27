import { tr, term, amount, phrase, dateTime } from '../i18n'
import { fileSummary, missingFiles } from './assets'
import { History, Layers, Box, Folder, FolderOpen, Heart, X } from 'lucide-react'
import type { Model, Project } from './types'
import { fileName, statuses } from '../projects/projects'
import { readable } from './format'
import { canPreview } from '../preview/posters'
import Poster from './Poster'
import type { GameKind } from './categories'
import CategoryPicker from './CategoryPicker'
import { GameInfo } from './Textures'
import './inspector.css'

type Props = {
  grouping: () => void
  project: Project
  models: Model[]
  history: (model: Model) => void
  reclassify: (model: Model, kind: GameKind | 'auto') => void
  selected: Model[]
  busy: boolean
  clear: () => void
  open: (m: Model) => void
  reveal: (m: Model) => void
  favorite: (m: Model) => void
  setCover: (m: Model) => void
  batchFavorite: (models: Model[], value: boolean) => void
}

const total = (models: Model[]) => readable(fileSummary(models).bytes)

function Overview({ project, models }: Pick<Props, 'project' | 'models'>) {
  const manual = models.filter((m) => m.manual).length
  const missing = models.filter((m) =>
    missingFiles(m).some((file) => file.missing && !file.offline),
  ).length
  const offline = project.folders.some((f) => f.offline)
  return (
    <>
      <div className="inspector-heading">
        <h2>{tr('项目概览')}</h2>
        <span className="inspector-status">{term(statuses[project.status])}</span>
      </div>
      {project.description && <p className="inspector-description">{project.description}</p>}
      <dl>
        <dt>{tr('资产数量')}</dt>
        <dd>{models.length}</dd>
        <dt>{tr('关联文件')}</dt>
        <dd>{fileSummary(models).files}</dd>
        <dt>{tr('文件总量')}</dt>
        <dd>
          {total(models)}
          {offline && tr('（含离线估算）')}
        </dd>
        <dt>{tr('已收藏')}</dt>
        <dd>{models.filter((m) => m.favorite).length}</dd>
        {missing > 0 && (
          <>
            <dt>{tr('有缺失的资产')}</dt>
            <dd className="inspector-alert">{missing}</dd>
          </>
        )}
      </dl>
      <section className="inspector-sources">
        <h3>{tr('文件来源')}</h3>
        {project.folders.map((f) => (
          <div key={f.path} title={f.path}>
            <Folder size={15} />
            <span>{f.path === project.localRoot ? project.name : fileName(f.path)}</span>
            {f.offline && <small className="inspector-alert">{tr('离线')}</small>}
          </div>
        ))}
        {manual > 0 && (
          <div>
            <Box size={15} />
            <span>{tr('单独导入')}</span>
            {manual}
          </div>
        )}
        {!project.folders.length && manual === 0 && <p>{tr('连接本地文件夹，或单独导入模型。')}</p>}
      </section>
      <dl className="inspector-shortcuts">
        <dt>{tr('连续选择')}</dt>
        <dd>
          <kbd>Shift</kbd> {tr('+ 单击')}
        </dd>
        <dt>{tr('增减选择')}</dt>
        <dd>
          <kbd>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'}</kbd> {tr('+ 单击')}
        </dd>
        <dt>{tr('预览模型')}</dt>
        <dd>
          <kbd>{tr('空格')}</kbd> {tr('或双击')}
        </dd>
      </dl>
    </>
  )
}

function Single({
  selected,
  reclassify,
  history,
  open,
  reveal,
  favorite,
  setCover,
}: Pick<Props, 'selected' | 'reclassify' | 'history' | 'open' | 'reveal' | 'favorite' | 'setCover'>) {
  const [model] = selected
  const available = !model.offline && !model.missing
  const preview = canPreview(model)
  const role = preview
    ? tr('主预览')
    : ['blend', 'max', 'c4d', 'ma', 'mb', 'skp'].includes(model.format)
      ? tr('源工程')
      : tr('模型文件')
  return (
    <>
      <div className="inspector-picture">
        <Poster key={[model.id, model.mtime, model.bytes].join(':')} m={model} onReady={setCover} />
      </div>
      <div className="inspector-model">
        <div className="inspector-heading">
          <h3 title={model.name}>{model.name}</h3>
          <button
            className="plain"
            title={model.favorite ? tr('取消收藏') : tr('添加收藏')}
            aria-pressed={model.favorite}
            onClick={() => favorite(model)}
          >
            <Heart size={17} fill={model.favorite ? 'currentColor' : 'none'} />
          </button>
        </div>
        <div className="inspector-subtitle">
          {model.asset ? amount(model.asset.members.length, 'file') : model.format.toUpperCase()} ·{' '}
          {readable(model.bytes)} · {model.asset ? tr('已归组') : role}
        </div>
        {model.tags.length > 0 && (
          <div className="inspector-tags">
            {model.tags.map((tag) => (
              <span key={tag} title={tag}>
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="inspector-actions">
        <button className="action black" onClick={() => open(model)}>
          <Box size={15} />
          {model.asset ? tr('资产详情') : available && preview ? tr('预览模型') : tr('查看详情')}
        </button>
        <button
          className="action"
          onClick={() => reveal(model)}
          disabled={!available}
          title={available ? tr('打开所在位置') : model.offline ? tr('目录离线') : tr('原件缺失')}
        >
          <FolderOpen size={15} />
          {tr('定位文件')}
        </button>
      </div>
      <button className="md-version-link" onClick={() => history(model)}>
        <History size={15} /> {tr('版本记录')}
      </button>
      <CategoryPicker model={model} reclassify={reclassify} />
      {model.asset && missingFiles(model).length > 0 && (
        <p className="inspector-alert">
          {phrase('linkedMissing', { files: amount(missingFiles(model).length, 'linked') })}
        </p>
      )}
      {available && <GameInfo key={model.id + ':' + model.mtime} model={model} />}
      <dl>
        <dt>{tr('来源')}</dt>
        <dd>{model.manual ? tr('单独导入') : tr('项目目录')}</dd>
        <dt>{tr('修改时间')}</dt>
        <dd>{dateTime(model.mtime)}</dd>
      </dl>
      <div className="inspector-location">
        <h4>{tr('文件路径')}</h4>
        <p title={model.path}>
          <bdi>{model.path}</bdi>
        </p>
      </div>
    </>
  )
}

function Multiple({
  grouping,
  selected,
  batchFavorite,
  busy,
  setCover,
}: Pick<Props, 'grouping' | 'selected' | 'batchFavorite' | 'busy' | 'setCover'>) {
  const favorites = selected.filter((m) => m.favorite).length
  const allLiked = favorites === selected.length
  const formats = [...new Set(selected.map((m) => m.format.toUpperCase()))].sort()
  const offline = selected.filter((m) => m.offline).length
  const missing = selected.filter((m) => m.missing && !m.offline).length
  return (
    <>
      <div className="inspector-samples">
        {selected.slice(0, 4).map((m) => (
          <Poster key={m.id} m={m} onReady={setCover} />
        ))}
      </div>
      <div className="inspector-model">
        <h3>{phrase('selected', { assets: amount(selected.length, 'asset') })}</h3>
        <div className="inspector-subtitle">
          {total(selected)} · {phrase('favorites', { n: favorites })}
        </div>
      </div>
      <div className="inspector-actions">
        {selected.filter((m) => m.asset).length < 2 && (
          <button className="action black" disabled={busy} onClick={grouping}>
            <Layers size={15} />
            {selected.some((m) => m.asset) ? tr('加入资产') : tr('归为资产')}
          </button>
        )}
        <button className="action" disabled={busy} onClick={() => batchFavorite(selected, !allLiked)}>
          <Heart size={16} />
          {allLiked ? tr('取消全部收藏') : tr('全部收藏')}
        </button>
      </div>
      <dl>
        <dt>{tr('文件格式')}</dt>
        <dd>{formats.join('、')}</dd>
        <dt>{tr('目录离线')}</dt>
        <dd>{amount(offline, 'item')}</dd>
        <dt>{tr('原件缺失')}</dt>
        <dd>{amount(missing, 'item')}</dd>
      </dl>
    </>
  )
}

export default function Inspector(props: Props) {
  const count = props.selected.length
  const panel = count === 0 ? 'project' : count === 1 ? 'single' : 'multiple'
  const title = count === 0 ? tr('项目概览') : count === 1 ? tr('资产信息') : tr('批量操作')
  return (
    <aside className="inspector" data-panel={panel} aria-label={title}>
      {count === 0 ? (
        <Overview project={props.project} models={props.models} />
      ) : (
        <>
          <div className="inspector-heading inspector-top">
            <h2>{title}</h2>
            <button
              className="plain"
              aria-label={tr('清除选择')}
              title={tr('清除选择  Esc')}
              onClick={props.clear}
            >
              <X size={16} />
            </button>
          </div>
          {count === 1 ? <Single {...props} /> : <Multiple {...props} />}
        </>
      )}
    </aside>
  )
}
