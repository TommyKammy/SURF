import { escape as e, icon, t } from '../ui.js';
import { assetStatusLabel } from '../assets-ui.js';
import { errorSlot } from './common.js';

function summary(asset) {
  return `<span class="asset-caption"><strong>${e(asset.name)}</strong>
    <small><span class="mono">${e(asset.asset_tag)}</span> · ${e(assetStatusLabel(asset.status))} · ${e(asset.group_name)}</small></span>`;
}

export function panel(person) {
  const list = '#assets?' + new URLSearchParams({ assigneeId: person.id });
  return `<section class="card user-assets" aria-labelledby="asset-heading">
    <div class="card-heading">
      <h3 id="asset-heading">${e(t('利用資産'))} <span class="view-count">${person.asset_count}</span></h3>
      ${person.active ? `<button type="button" class="button secondary" data-action="user-assign">${icon('plus')}${e(t('資産を割り当て'))}</button>` : ''}
    </div>
    ${person.assets.length ? `<ul>${person.assets.map(asset => `<li>
      <a href="${e(list)}&amp;id=${e(encodeURIComponent(asset.id))}">${icon('box')}${summary(asset)}</a>
      ${asset.group_active ? `<button type="button" class="button secondary" data-action="user-release" data-id="${e(asset.id)}"
        aria-label="${e(t('割り当てを解除'))} ${e(asset.asset_tag)}">${e(t('解除'))}</button>` : ''}
    </li>`).join('')}</ul>` : `<p class="muted padded-note">${e(t('割り当てられた資産はありません。'))}</p>`}
    ${person.asset_count > person.assets.length ? `<a class="card-footer" href="${e(list)}">${e(t('すべて見る'))} ${icon('arrow')}</a>` : ''}
  </section>`;
}

export function assignment(person, asset) {
  const release = Boolean(asset);
  return `<form id="user-assignment" class="form-stack" data-user="${e(person.id)}">
    <div class="profile-summary"><strong>${e(t(person.name))}</strong><small>${e(person.email || person.id)}</small></div>
    ${release ? `<input type="hidden" name="asset" value="${e(asset.id)}" data-version="${asset.version}">
      ${summary(asset)}<p>${e(t('利用者の紐付けを解除します。資産の状態と履歴は残ります。'))}</p>`
      : `<label>${e(t('未割り当ての資産を検索'))}<span class="search-field">${icon('search')}
        <input name="q" type="search" maxlength="80" autocomplete="off" autofocus placeholder="${e(t('管理番号・名称・シリアル番号'))}"></span></label>
      <div class="asset-choices" aria-live="polite"></div>
      <p class="muted">${e(t('利用者のみ変更します。資産の状態は変わりません。'))}</p>`}
    ${errorSlot}
    <div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button type="submit" class="button primary" ${release ? '' : 'disabled'}>${e(t(release ? '割り当てを解除' : '割り当てる'))}</button>
    </div>
  </form>`;
}

export function choices({ assets, truncated }) {
  if (!assets.length) return `<p class="muted">${e(t('該当する未割り当て資産はありません。'))}</p>`;
  return assets.map(asset => `<label><input type="radio" required name="asset" value="${e(asset.id)}" data-version="${asset.version}">
    ${summary(asset)}</label>`).join('') +
    (truncated ? `<p class="muted">${e(t('最新10件を表示しています。検索で絞り込めます。'))}</p>` : '');
}
