// 「アプリをインストール」の処理。ヘッダーのボタンと、起動時のお知らせから使う。
import { showInfo } from './uiState';
import { inIframe } from '../platform/caps';
import { canInstallHere, installAvailable, promptInstall } from '../platform/pwa';

const APP_ZIP = 'ローカル動画エディタ-アプリ版.zip';

/** 「アプリをインストール」: その場で入れられればブラウザの確認を、無理なら手順を出す */
export async function installApp() {
  if (installAvailable.value) {
    await promptInstall();
    return;
  }
  if (!canInstallHere()) {
    const where = inIframe() ? 'この試用ページ（ほかのページの中に埋め込まれた表示）' : 'このファイルを直接開いた状態';
    await showInfo(
      'アプリをインストール',
      `${where}からは、ブラウザがインストールを受け付けません。\n\n` +
        `1. アプリ版（${APP_ZIP}）を好きな場所に展開します。\n` +
        '2. Windows は start-app-server.bat、Mac は start-app-server.command を起動します。\n' +
        '3. Chrome か Edge で http://localhost:8723/ が開いたら、右上の「アプリをインストール」をもう一度押します。\n\n' +
        '詳しくはフォルダ内の「アプリとして入れる手順.txt」を見てください。',
    );
    return;
  }
  await showInfo(
    'アプリをインストール',
    'ブラウザがまだインストールの準備をしていないか、このブラウザでは入れられません。\n\n' +
      '・Chrome か Edge で開いてください。\n' +
      '・アドレスバーの右にあるインストールのアイコン、またはブラウザのメニューの「アプリをインストール」（Edge は「アプリ」→「このサイトをアプリとしてインストール」）からも入れられます。\n' +
      '・すでに入れてある場合は、スタートメニューやデスクトップのアプリから開いてください。',
  );
}
