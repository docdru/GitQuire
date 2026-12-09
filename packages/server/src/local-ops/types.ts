export interface DeviceVerificationEvent {
  type: 'verification';
  user_code: string;
  verification_uri: string;
  expires_in: number;
}

export interface DeviceCompleteEvent {
  type: 'complete';
  host: string;
  login: string;
  name?: string;
  email?: string;
  avatarUrl?: string;
}

export interface DeviceErrorEvent {
  type: 'error';
  message: string;
}

export type AuthEvent = DeviceVerificationEvent | DeviceCompleteEvent | DeviceErrorEvent;
