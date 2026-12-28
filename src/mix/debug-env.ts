import getI18n from '../helpers/i18n'
import type config from './context/config'

type DebugEnvConfig = Pick<typeof config, 'getDisallowedDebugEnvs' | 'getDefaultDebugEnv'>

export function getDebugEnvOptions(data: any, config: DebugEnvConfig) {
  const envNames: string[] = data?._debugEnvs ?? [];
  const disallowedDebugEnvs = new Set(config.getDisallowedDebugEnvs());
  const debugEnvOptions: { label: string; value: string }[] = [];

  if (!disallowedDebugEnvs.has('prod')) {
    debugEnvOptions.push({label: getI18n({ zh: '正式环境', en: 'Production' }), value: 'prod'});
  }

  if (envNames.includes('mock') && !disallowedDebugEnvs.has('mock')) {
    debugEnvOptions.unshift({label: getI18n({ zh: '测试环境', en: 'Test' }), value: 'mock'});
  }

  envNames.forEach(name => {
    if (name !== 'mock' && name !== 'prod' && !disallowedDebugEnvs.has(name)) {
      debugEnvOptions.push({label: name, value: name});
    }
  });

  return debugEnvOptions;
}

export function getDefaultDebugEnv(data: any, config: DebugEnvConfig) {
  const defaultDebugEnv = config.getDefaultDebugEnv()
  const debugEnvOptions = getDebugEnvOptions(data, config)

  if (defaultDebugEnv && debugEnvOptions.find((item: any) => item.value === defaultDebugEnv)) {
    return defaultDebugEnv
  }

  return debugEnvOptions[0]?.value ?? 'prod';
}
