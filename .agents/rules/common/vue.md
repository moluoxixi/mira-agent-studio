# Vue 3 与 TypeScript 工程规范

适用于采用组合式 API 的 Vue 3 项目。强制项用于检查正确性、安全与可访问性，推荐项按现有组件和工具链选用。下方目录模板可单独复用，具体目录和验证命令由接入项目确定。

## 强制

- 用类型声明组件的属性和事件参数。父组件持有传入的数据，子组件通过事件或约定的双向绑定请求更新。编辑草稿与原始数据分开，取消后原值保持不变。
- 外部数据按契约校验后再使用。来源不明的值从 `unknown` 收窄，不能用 `any`、双重断言或非空断言掩盖契约错误。用户输入和模型输出默认按文本渲染，不编译为模板。富文本按项目安全策略清洗。
- 派生值计算保持无副作用。列表使用同级唯一、稳定的键，可增删或重排的行不用下标。筛选与整组显隐分开处理，单个元素不混用 `v-if` 和 `v-for`。
- 切换身份、资源或筛选条件时取消旧请求或忽略旧结果，旧请求的成功、失败和加载结束都不能覆盖当前状态。作用域结束时清理手动注册的监听、定时器和订阅。
- 区分加载、空结果和失败，提交期间防止重复写入。失败时保留可重试的输入，结果未知时按原操作核实。表单、图标按钮有可访问名称，主要操作支持键盘，弹窗关闭后恢复焦点。
- 测试从公开输入、事件和可见结果断言行为。涉及异步切换时让旧请求最后成功或失败，检查当前内容、错误提示及加载状态。

## 推荐

- 新组件用多词 PascalCase 名称和 `<script setup lang="ts">`。用 `defineProps`、`defineEmits` 表达业务语义，通过插槽开放布局差异。
- 状态由最小的共同使用范围持有。派生值用 `computed`，需要跟随变化执行副作用时用侦听器。可独立复用的有状态逻辑提取为 `useXxx`，纯计算保留为普通函数。
- 样式优先复用项目主题变量，局部样式限定作用范围。通过公开属性或插槽调整公共组件，避免从页面覆盖其内部结构。

### 多模块项目的目录模板

按业务组、模块、子页面组织。下图路径相对 `src/`，方括号中的名称由项目选定。保留实际用到的目录和声明。

```text
main.ts                         注册应用、收集声明、挂载
App.vue                         选择布局
layouts/[LayoutName]/index.vue  导航、页面容器和跨页上下文
modules/[业务组]/[模块]/
  index.vue                     模块首页
  route.ts                      路径、别名、页面加载入口
  permission.ts                 页面资源、操作权限和可见条件
  api.ts                        接口方法、路径与归属
  client.ts                     具名调用、参数组装和返回值校验
  pages/[子页]/index.vue         共用模块资源的子页面
  components/[组件名]/index.vue  模块内部复用的组件
  composables/useXxx.ts         模块内部复用的状态逻辑
  public.ts                     对外开放的函数和类型
  ui.ts                         对外开放的组件
```

- 有独立资源和权限边界的页面单独建模块。复用父模块资源的子页共用父级声明。纯分组、无路由的业务组件不生成空页面。按实际注册机制收集声明，避免在布局里重复维护路由和权限表。
- 单页私有的组件、组合函数、样式和测试放在该页目录。同模块多个页面共用时移到模块根下的对应目录。跨模块仍有业务归属时，通过 `public.ts` 或 `ui.ts` 具名导出。只有无业务归属的能力进入顶层 `components/`、`composables/` 或 `utils/`。
- 通用路由解析、权限判断、网络传输分别放在 `router/`、`permissions/`、`utils/request/`。模块声明描述自己，客户端不控制弹窗、提示或导航。菜单可见性和路由判断只控制界面，服务端仍按请求授权。
- 跨模块共享的类型、常量放 `types/`、`constants/`，已有公共契约优先复用。主题和基础样式放 `styles/`，静态资源放 `assets/`。公共层不反向依赖布局或业务模块。

## 参考

Vue 官方的[组件命名与列表规则](https://vuejs.org/style-guide/rules-essential.html)、[组件类型](https://cn.vuejs.org/guide/typescript/composition-api.html)、[组合式函数](https://cn.vuejs.org/guide/reusability/composables.html)、[侦听器清理](https://cn.vuejs.org/guide/essentials/watchers.html#side-effect-cleanup)、[安全建议](https://cn.vuejs.org/guide/best-practices/security.html)与[测试指南](https://cn.vuejs.org/guide/scaling-up/testing.html)，以及 [GitLab Vue 指南](https://docs.gitlab.com/development/fe_guide/style/vue/)和[腾讯 TDesign 组件测试规范](https://github.com/Tencent/tdesign-vue-next/blob/develop/packages/tdesign-vue-next/test/README.md)。
