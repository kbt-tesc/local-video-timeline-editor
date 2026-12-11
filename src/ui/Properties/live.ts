import type { Project } from '../../model';
import { store } from '../../state/store';

/** スライダー用: 操作中は preview、確定で commitPreview */
export function live<T>(apply: (p: Project, v: T) => Project, label: string) {
  return {
    onInput: (v: T) => store.preview(apply(store.project.value, v)),
    onCommit: (v: T) => {
      store.preview(apply(store.project.value, v));
      store.commitPreview(label);
    },
    /** 値が元に戻って確定されなかった操作の仮反映を取り消す */
    onCancel: () => store.cancelPreview(),
  };
}

/** 即時確定 */
export function commitWith(p: Project, label: string) {
  store.commit(p, label);
}
