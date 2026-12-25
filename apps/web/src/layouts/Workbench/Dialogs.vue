<script setup lang="ts">
import { ui } from '../../composables/useUi'
import ConfirmDialog from '../../components/ConfirmDialog/index.vue'

import { Releases, Checks, TransferDialog, TrialDialog } from '../../modules/workbench/agent/ui'
import { SkillForm } from '../../modules/resources/skills/ui'
import { Connect } from '../../modules/resources/mcp/ui'
import { GuideDialog } from '../../modules/workbench/home/ui'
import { TeamDialog } from '../../modules/settings/team/ui'
import { AccountDialog } from '../../modules/settings/access/ui'
</script>
<template>
  <Releases v-if="['history', 'publish', 'rollback'].includes(ui.dialog)" :key="ui.dialog" />
  <SkillForm v-else-if="ui.dialog === 'skill'" />
  <Connect v-else-if="ui.dialog === 'connect'" :key="ui.payload?.id" />
  <Checks v-else-if="ui.dialog === 'checks'" />

  <ConfirmDialog v-else-if="ui.dialog === 'confirm'" />
  <TrialDialog v-else-if="ui.dialog === 'trial'" />
  <TransferDialog v-else-if="ui.dialog === 'transfer'" />
  <GuideDialog v-else-if="ui.dialog === 'guide'" />
  <TeamDialog v-else-if="['newTeam', 'join', 'invite'].includes(ui.dialog)" />
  <AccountDialog v-else />
</template>
