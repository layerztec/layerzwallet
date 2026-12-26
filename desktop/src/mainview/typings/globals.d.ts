import { IBreezAdapter } from '@shared/class/wallets/breez-wallet';
import { ISparkAdapter } from '@shared/class/wallets/spark-wallet';
import { IRgbAdapter } from '@shared/types/rgb-adapter';

declare function alert(message: string): void;

declare global {
  var breezAdapter: IBreezAdapter;
  var sparkAdapter: ISparkAdapter;
  // Declared for the shared code that reads it. Desktop has no RGB engine:
  // nothing sets it, and the RGB networks are not offered here (see Home.tsx).
  var rgbAdapter: IRgbAdapter;
  var handleError: ((error: unknown, context?: string) => void | Promise<void>) | undefined;
  var __DEV__: boolean | undefined;
}
