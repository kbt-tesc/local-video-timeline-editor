import { store } from '../../state/store';
import { ClipProps } from './ClipProps';
import { ProjectProps } from './ProjectProps';
import { SrtTools, SubtitleProps } from './SubtitleProps';
import { addSubtitleAtPlayhead } from '../../app/actions';
import { Icon } from '../icons';

/** 選択に応じたプロパティ。mode でモバイルのタブに合わせて絞る */
export function Properties({ mode = 'all' }: { mode?: 'all' | 'edit' | 'subtitle' }) {
  const sel = store.selection.value;
  const p = store.project.value;
  if (sel?.kind === 'clip' && mode !== 'subtitle') {
    const index = p.mainTrack.clips.findIndex((c) => c.id === sel.id);
    if (index >= 0) return <ClipProps key={sel.id} clip={p.mainTrack.clips[index]} index={index} />;
  }
  if (sel?.kind === 'subtitle' && mode !== 'edit') {
    const sub = p.subtitleTrack.items.find((s) => s.id === sel.id);
    if (sub) return <SubtitleProps key={sel.id} sub={sub} />;
  }
  if (mode === 'subtitle') {
    return (
      <div class="props">
        <div class="props-title">
          <div class="props-title-text">
            <strong>字幕</strong>
            <span class="muted">タイムラインの字幕を選ぶと編集できます（{p.subtitleTrack.items.length} 件）</span>
          </div>
        </div>
        <div class="button-row pad">
          <button type="button" class="btn primary" onClick={() => addSubtitleAtPlayhead()}>
            <Icon name="text" size={16} /> 再生ヘッドの位置に字幕を追加
          </button>
        </div>
        <SrtTools />
      </div>
    );
  }
  if (mode === 'edit' && p.mainTrack.clips.length > 0) {
    return (
      <div class="props">
        <p class="muted pad">タイムラインのクリップをタップすると、速度・効果・トランジションなどを編集できます。</p>
        <ProjectProps />
      </div>
    );
  }
  return <ProjectProps />;
}
