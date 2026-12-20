<script>
import { describeFailure } from '../assets/js/noticeText.js'
import { requireCurrentSignViolations } from '../assets/js/currentSignRefusal.js'

const listed = (names) => names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

// MKF refused an operating point because a winding's current has the opposite sign to the MAS convention (ABT #3527). It
// stops at the first one, and a file often has the same mistake in all of them, so the engine is asked for the whole list.
// Names them and offers to invert exactly those. The engine inverts; here its answers replace the excitations, and the
// caller calculates again on `inverted`. Nothing changes until the button is pressed.
export default {
    // outdated: the waveforms this offer is about were changed by something else, so it no longer holds.
    emits: ['inverted', 'outdated'],
    props: {
        dataTestLabel: { type: String, default: '' },
        // currentSignRefusalOf's answer (currentSignRefusal.js).
        refusal: { type: Object, required: true },
        // The calculation that was refused, one of CurrentSignCalculation (currentSignRefusal.js).
        calculation: { type: String, required: true },
        masStore: { type: Object, required: true },
        // The host's task queue: assessCurrentSignConvention and invertExcitationCurrent.
        taskQueueStore: { type: Object, required: true },
    },
    data() {
        return {
            // [{operatingPointIndex, windingIndices}]; null while the engine is asked.
            violations: null,
            // The waveforms the violations were found in.
            assessedWaveforms: '',
            assessError: '',
            inverting: false,
            invertError: '',
        };
    },
    computed: {
        waveforms() {
            return JSON.stringify(this.masStore.mas.inputs.operatingPoints.map((operatingPoint) =>
                operatingPoint.excitationsPerWinding.map((excitation) => [excitation?.current?.waveform?.data, excitation?.voltage?.waveform?.data])));
        },
        // The operating points grouped by the windings that are wrong in them: usually one group.
        groups() {
            const groups = new Map();
            for (const { operatingPointIndex, windingIndices } of this.violations) {
                const key = windingIndices.join();
                if (!groups.has(key)) groups.set(key, { key, windingIndices, operatingPoints: [] });
                groups.get(key).operatingPoints.push(this.operatingPointName(operatingPointIndex));
            }
            return [...groups.values()].map((group) => ({ ...group, windingsText: this.windingsText(group.windingIndices), operatingPointsText: listed(group.operatingPoints) }));
        },
        several() {
            return this.violations.length > 1 || this.violations[0].windingIndices.length > 1;
        },
        condition() {
            if (this.groups.length > 1) return 'These currents have the wrong sign, so nothing was calculated:';
            const [{ windingIndices, windingsText, operatingPoints, operatingPointsText }] = this.groups;
            const subject = windingIndices.length > 1 ? `currents of ${windingsText} have` : `current of ${windingsText} has`;
            return operatingPoints.length > 1
                ? `The ${subject} the wrong sign in ${operatingPointsText}, so nothing was calculated.`
                : `${operatingPointsText}: the ${subject} the wrong sign, so nothing was calculated.`;
        },
        consequence() {
            const where = this.violations.length > 1 ? 'these operating points' : 'this operating point';
            return this.several
                ? `Inverting them changes the sign of every sample, in ${where} only. They are then listed as custom waveforms, and the calculation runs again.`
                : `Inverting it changes the sign of every sample, in ${where} only. It is then listed as a custom waveform, and the calculation runs again.`;
        },
        action() {
            return this.several ? 'Invert these currents' : `Invert the current of ${this.windingsText(this.violations[0].windingIndices)}`;
        },
    },
    watch: {
        refusal: {
            immediate: true,
            handler() {
                this.assess();
            },
        },
        waveforms() {
            if (this.waveforms !== this.assessedWaveforms) this.$emit('outdated');
        },
    },
    methods: {
        windingsText(windingIndices) {
            // The coil's names, as everywhere in the app: an excitation's own name may be another winding's.
            const coil = this.masStore.mas.magnetic?.coil?.functionalDescription;
            return listed(windingIndices.map((index) => coil?.[index]?.name || `winding ${index + 1}`));
        },
        operatingPointName(index) {
            return this.masStore.mas.inputs.operatingPoints[index]?.name || `Operating point ${index + 1}`;
        },
        async assess() {
            const refusal = this.refusal;
            this.violations = null;
            this.assessError = '';
            this.invertError = '';
            this.assessedWaveforms = this.waveforms;
            const { inputs, magnetic } = this.masStore.mas;
            let violations = [refusal];
            let assessError = '';
            if (inputs.operatingPoints.length > 1) {
                try {
                    violations = requireCurrentSignViolations(
                        await this.taskQueueStore.assessCurrentSignConvention(inputs, magnetic, this.calculation), refusal);
                }
                catch (error) {
                    // The refused operating point is known all the same: it is offered, and the rest is said to be unknown.
                    assessError = `The other operating points could not be checked: ${describeFailure(error).message}`;
                }
            }
            if (refusal !== this.refusal) return;
            this.violations = violations;
            this.assessError = assessError;
        },
        async invert() {
            this.inverting = true;
            this.invertError = '';
            try {
                const excitationsOf = (operatingPointIndex) => this.masStore.mas.inputs.operatingPoints[operatingPointIndex].excitationsPerWinding;
                const given = this.violations.flatMap(({ operatingPointIndex, windingIndices }) => windingIndices.map((windingIndex) =>
                    ({ operatingPointIndex, windingIndex, excitation: excitationsOf(operatingPointIndex)[windingIndex] })));
                const inverted = await Promise.all(given.map(({ excitation }) => this.taskQueueStore.invertExcitationCurrent(excitation)));
                // Written together, and only onto the waveforms that were refused: inverting one the user has replaced
                // meanwhile would undo that edit.
                if (this.waveforms !== this.assessedWaveforms) {
                    throw new Error('the operating points changed while the engine was inverting. Nothing was inverted.');
                }
                given.forEach(({ operatingPointIndex, windingIndex, excitation }, i) => {
                    excitationsOf(operatingPointIndex)[windingIndex] = { ...excitation, current: inverted[i].current };
                });
                this.assessedWaveforms = this.waveforms;
                this.$emit('inverted');
            }
            catch (error) {
                this.invertError = `${this.several ? 'The currents' : 'The current'} could not be inverted: ${describeFailure(error).message}`;
            }
            finally {
                this.inverting = false;
            }
        },
    },
};
</script>

<template>
    <div class="current-sign-offer" role="alert" :data-cy="dataTestLabel + '-CurrentSignOffer'">
        <p v-if="violations == null">A current has the wrong sign. Checking every operating point…</p>
        <template v-else>
            <p class="current-sign-offer-condition">{{ condition }}</p>
            <ul v-if="groups.length > 1" class="current-sign-offer-condition">
                <li v-for="group in groups" :key="group.key">{{ group.windingsText }}: {{ group.operatingPointsText }}</li>
            </ul>
            <p v-if="assessError" :data-cy="dataTestLabel + '-CurrentSignOffer-assess-error'">{{ assessError }}</p>
            <p>A positive current goes into the dot on the primary side, and out of the dot on every other winding.</p>
            <p>{{ consequence }}</p>
            <button
                type="button"
                class="current-sign-offer-action"
                :disabled="inverting"
                :data-cy="dataTestLabel + '-CurrentSignOffer-invert'"
                @click="invert"
            >{{ action }}</button>
            <p v-if="invertError" class="current-sign-offer-error" :data-cy="dataTestLabel + '-CurrentSignOffer-error'">{{ invertError }}</p>
        </template>
    </div>
</template>

<style scoped>
.current-sign-offer {
    max-width: 42rem;
    padding: 0.5rem 0.4rem;
    text-align: left;
    font-size: 0.85rem;
    line-height: 1.4;
    overflow-wrap: anywhere;
}
.current-sign-offer p,
.current-sign-offer ul {
    margin: 0 0 0.4rem;
}
.current-sign-offer ul {
    padding-left: 1.2rem;
}
.current-sign-offer-condition {
    font-weight: 600;
}
.current-sign-offer-condition,
.current-sign-offer .current-sign-offer-error {
    color: var(--p-danger);
}
.current-sign-offer .current-sign-offer-error {
    margin: 0.4rem 0 0;
}
.current-sign-offer-action {
    padding: 0.35rem 0.75rem;
    border: 1px solid var(--p-primary);
    border-radius: 4px;
    background: transparent;
    color: var(--p-primary);
    font: inherit;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
}
.current-sign-offer-action:hover:not(:disabled),
.current-sign-offer-action:focus-visible {
    background: var(--p-primary);
    color: var(--p-dark);
}
.current-sign-offer-action:disabled {
    opacity: 0.5;
    cursor: default;
}
</style>
