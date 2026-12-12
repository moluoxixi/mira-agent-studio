<script setup lang="ts">
import { computed, useId } from 'vue'
const props = withDefaults(defineProps<{ icon?: number; size?: number }>(), { icon: 0, size: 52 })
const id = 'av' + useId().replace(/-/g, '')
const tones = [
  ['#efedff', '#e0daff', '#b6a8ff', '#7553ed', '#4125b9', '#413587', '#21154a', '#acfff2'],
  ['#e1f9f4', '#c2f0e6', '#6cdecd', '#17b19f', '#008478', '#12675f', '#03393e', '#9dfff5'],
  ['#fff1df', '#ffe0bc', '#ffc45b', '#ff9331', '#d55210', '#88491e', '#3c211c', '#ffeb91'],
  ['#e8f4ff', '#cee5fe', '#8ed5ff', '#4590f2', '#255bd4', '#1e488b', '#10204e', '#9eeaff'],
  ['#ffeaf0', '#ffd7e7', '#ff9dc2', '#f45b92', '#d72e69', '#943361', '#521b46', '#ffdaf2'],
  ['#f1edff', '#e3dbfc', '#c7a5ff', '#9065e6', '#6134ba', '#533688', '#2d174e', '#ffcfec'],
  ['#ebf8e4', '#d8f4ce', '#97d772', '#59b951', '#348141', '#376924', '#153e25', '#e1ff98'],
  ['#ffebe4', '#ffd4c7', '#ffa17a', '#f7684c', '#cf3537', '#9a4137', '#501c26', '#ffecbd'],
  ['#e3f8fc', '#c9eef7', '#77def0', '#26aecf', '#0b83a5', '#15718b', '#0f364c', '#9cffff'],
  ['#fff8cd', '#ffe79d', '#ffe57e', '#ffbd40', '#d68426', '#a4601b', '#532d09', '#ffeb98'],
  ['#e9edf8', '#d5dced', '#aabada', '#7084a9', '#516592', '#495881', '#13203c', '#c3edff'],
  ['#ffe6fc', '#f7cff9', '#f297fa', '#bf58d9', '#8d34b0', '#722e92', '#381356', '#fff0ff'],
]
const c = computed(() => tones[props.icon] || tones[0])
const paint = (key: string) => 'url(#' + id + key + ')'
</script>
<template>
  <svg :width="size" :height="size" viewBox="0 0 80 80" class="mascot" fill="none" aria-hidden="true">
    <defs>
      <linearGradient :id="id + 'tile'" x2=".55" y2="1">
        <stop :stop-color="c[0]" />
        <stop offset="1" :stop-color="c[1]" />
      </linearGradient>
      <radialGradient :id="id + 'shell'" cx=".35" cy=".14" r=".94">
        <stop stop-color="white" />
        <stop offset=".5" :stop-color="c[0]" />
        <stop offset=".89" :stop-color="c[2]" />
        <stop offset="1" :stop-color="c[3]" />
      </radialGradient>
      <radialGradient :id="id + 'color'" cx=".36" cy=".16" r=".88">
        <stop :stop-color="c[2]" />
        <stop offset=".62" :stop-color="c[3]" />
        <stop offset="1" :stop-color="c[4]" />
      </radialGradient>
      <linearGradient :id="id + 'screen'" x1=".32" y1="0" x2=".58" y2="1">
        <stop :stop-color="c[5]" />
        <stop offset="1" :stop-color="c[6]" />
      </linearGradient>
      <linearGradient :id="id + 'light'" x1=".5" y1="0" x2=".5" y2="1">
        <stop stop-color="white" />
        <stop offset="1" :stop-color="c[7]" />
      </linearGradient>
      <clipPath :id="id + 'cut'"><rect width="80" height="80" rx="22" /></clipPath>
    </defs>
    <g :clip-path="paint('cut')">
      <rect width="80" height="80" :fill="paint('tile')" />
      <ellipse cx="40" cy="66" rx="22" ry="4.4" :fill="c[4]" opacity=".10" />
      <g
        :transform="
          [
            'rotate(-6 40 40)',
            'rotate(5 40 40)',
            'rotate(-8 40 40)',
            'rotate(0)',
            'rotate(5 40 40)',
            'rotate(-5 40 40)',
          ][icon % 6]
        "
      >
        <g v-if="icon === 4 || icon === 6">
          <path d="M19 32Q12 6 26 15L39 25 56 14Q67 10 61 35Z" :fill="paint('color')" />
          <path d="M21 25 20 18 29 24M59 25 60 18 51 24" fill="white" opacity=".64" />
        </g>
        <g v-else-if="icon === 5 || icon === 11">
          <rect
            x="26"
            y="6"
            width="10"
            height="25"
            rx="5"
            transform="rotate(-10 31 19)"
            :fill="paint('color')"
          />
          <rect
            x="45"
            y="6"
            width="10"
            height="25"
            rx="5"
            transform="rotate(10 50 19)"
            :fill="paint('color')"
          />
        </g>
        <g v-else-if="icon === 1 || icon === 8">
          <path
            d="M40 25C42 13 56 10 61 11 59 21 49 23 40 22M41 25Q27 25 25 13Q39 12 41 25"
            :fill="paint('color')"
          />
        </g>
        <g v-else>
          <path d="M40 26V16" :stroke="c[4]" stroke-width="3.6" />
          <circle cx="40" cy="14" r="5.4" :fill="paint('color')" />
          <circle cx="38.6" cy="12.4" r="1.6" fill="#fff" opacity=".8" />
        </g>
        <path
          v-if="icon === 3 || icon === 0 || icon === 7"
          d="M11 45Q10 20 40 20 70 20 69 45"
          :stroke="c[3]"
          stroke-width="4"
        />
        <rect x="7" y="35" width="66" height="19" rx="8" :fill="paint('color')" />
        <rect x="9" y="38" width="3" height="12" fill="#fff" opacity=".35" rx="1.5" />
        <rect
          x="13"
          y="22"
          width="54"
          height="42"
          :rx="icon % 2 ? 21 : 17"
          :fill="paint(icon % 3 !== 1 ? 'shell' : 'color')"
        />
        <path
          d="M23 28Q29 22 49 24"
          stroke="white"
          stroke-opacity=".66"
          stroke-width="2.4"
          stroke-linecap="round"
        />
        <rect
          x="18"
          y="30"
          width="44"
          height="28"
          rx="13"
          :fill="paint('screen')"
          stroke="white"
          stroke-opacity=".7"
          stroke-width="1.3"
        />
        <path d="M21 40Q23 30 40 32L31 40Z" fill="white" opacity=".10" />
        <g
          v-if="icon === 2 || icon === 6 || icon === 9"
          :stroke="c[7]"
          stroke-width="4"
          stroke-linecap="round"
        >
          <path d="M26 45Q30 37 34 45M46 45Q50 37 54 45" />
        </g>
        <g v-else :fill="paint('light')">
          <rect x="28" y="38" width="5.8" height="10" rx="2.9" />
          <path
            v-if="icon === 4 || icon === 7"
            d="m47 39 6 4-6 3"
            :stroke="c[7]"
            stroke-width="3"
            stroke-linecap="round"
            stroke-linejoin="round"
            fill="none"
          />
          <rect v-else x="46.2" y="38" width="5.8" height="10" rx="2.9" />
        </g>
        <path
          v-if="icon !== 3 && icon !== 8"
          d="M37 49Q40 52.5 43 49"
          :stroke="c[7]"
          stroke-width="1.9"
          stroke-linecap="round"
        />
        <g
          v-if="icon === 1 || icon === 5 || icon === 8"
          stroke="white"
          stroke-opacity=".62"
          stroke-width="1.6"
        >
          <circle cx="31" cy="43" r="8" />
          <circle cx="49" cy="43" r="8" />
          <path d="M39 43H41" />
        </g>
        <g v-else fill="#ff9dac" opacity=".85">
          <ellipse cx="26" cy="49.5" rx="2.9" ry="1.5" />
          <ellipse cx="54" cy="49.5" rx="2.9" ry="1.5" />
        </g>
        <path v-if="icon === 2 || icon === 7" d="m58 10 2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" :fill="c[3]" />
      </g>
    </g>
  </svg>
</template>
