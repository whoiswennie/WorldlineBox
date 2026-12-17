import { ipcRenderer } from 'electron';
import { COMPUTER_CHANNEL, type ComputerApi, type ComputerRequest } from '../../shared/computer-link';
import { MOBILE_ACCESS_CHANNEL, type MobileSettingsRequest, type MobileSettingsResult, type WorldlineBoxMobileAccessApi } from '../../shared/mobile-access';

export const mobileAccess: WorldlineBoxMobileAccessApi = Object.freeze({
  request: (input: MobileSettingsRequest) => ipcRenderer.invoke(MOBILE_ACCESS_CHANNEL, input) as Promise<MobileSettingsResult>,
});

export const computerLink: ComputerApi = Object.freeze({
  request: (input:ComputerRequest) => ipcRenderer.invoke(COMPUTER_CHANNEL,input),
});
