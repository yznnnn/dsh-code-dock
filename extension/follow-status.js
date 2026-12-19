'use strict'

function followStatusView(enabled, error) {
  if (error !== undefined && error !== null) {
    return {
      text: '$(warning) 跟随 DSH 修改',
      tooltip: `DSH 跟随状态不可用：${String(error)}`,
    }
  }
  return {
    text: `${enabled ? '$(eye)' : '$(eye-closed)'} 跟随 DSH 修改`,
    tooltip: enabled
      ? '已开启：DSH 的 edit / write / apply_patch 修改文件后，在 Code Server 中自动打开并显示 diff'
      : '已关闭：DSH 工具修改文件后不自动打开并显示 diff',
  }
}

module.exports = { followStatusView }
