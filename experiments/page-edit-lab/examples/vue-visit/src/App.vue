<script setup lang="ts">
import { ref } from 'vue';
import VisitDetails from './VisitDetails.vue';

const open = ref(false);
const day = ref('周一');
const days = ['周一', '周二', '周三'];
</script>

<template>
  <main>
    <header>
      <p>访客中心</p>
      <h1>预约入园</h1>
      <div class="actions">
        <button type="button" @click="open = !open">查看预约</button>
        <button type="button" @click="day = '周一'">重置日期</button>
      </div>
    </header>
    <section v-if="open" class="panel">
      <VisitDetails />
      <label>到访时间
        <select v-model="day"><option v-for="item in days" :key="item">{{ item }}</option></select>
      </label>
      <p>已选择：{{ day }}</p>
    </section>
  </main>
</template>

<style scoped>
main { --card-bg: #fff; margin: 0 auto; max-width: 760px; padding: 30px; }
header, .panel { padding: 24px; border-radius: var(--radius); background: var(--card-bg); margin-bottom: 16px; }
h1 { color: var(--title-color); }
.actions { display: flex; gap: 10px; }
button { color: white; padding: 8px 16px; background: var(--button-color); border: 0; border-radius: 8px; }
</style>
