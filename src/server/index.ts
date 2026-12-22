import { frameworkSettings } from '@kinde-oss/kinde-auth-react/utils';
import { version } from '../../package.json';
import { getServerSession } from './session';

frameworkSettings.framework = 'tanstack-start-react';
frameworkSettings.sdkVersion = version;

// Make the verified cookie store the active storage before any request, so js-utils helpers such
// as hasAuthenticationContext work in a server function even if nothing else has run yet. Not in
// the browser, where protect() imports this entry and the client store must stay active.
if (typeof window === 'undefined') {
  getServerSession();
}

export * from '@kinde/js-utils';
export { kindeAuthHandler } from './handlers';
export { protect } from './protect';
