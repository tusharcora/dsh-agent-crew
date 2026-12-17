/** The hub sections this package owns: Members (roster, editor, gallery, learning) and Connections (accounts and Slack). */
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { CrewConnections, type CrewConnectionsInjected } from './CrewConnections.tsx'
import { CrewLearning, type CrewLearningInjected } from './CrewLearning.tsx'
import { CrewPanel, type CrewPanelInjected } from './CrewPanel.tsx'
import { CrewSlack, type CrewSlackInjected } from './CrewSlack.tsx'
import type {} from './index.ts'
import css from './HubSections.module.css'

/** Everything the Members section receives. */
export type MembersSectionInjected = CrewPanelInjected & CrewLearningInjected

/** Everything the Connections section receives. */
export type ConnectionsSectionInjected = CrewConnectionsInjected & CrewSlackInjected

/**
 * The roster with its editor and gallery, then the lessons waiting for review.
 * @param props - roster and learning state, actions and copy.
 * @returns the section.
 */
export function MembersSection(props: InjectFace<MembersSectionInjected> & PropsLocale<'crew'>) {
  return (
    <div className={css.page}>
      <p className={css.lead}>{props.t('hub.membersLead')}</p>
      <div className={css.columns}>
        <div className={css.main}>
          <CrewPanel useMembers={props.useMembers} useRoster={props.useRoster} useEditRequest={props.useEditRequest}
            useRoutines={props.useRoutines} clearEditRequest={props.clearEditRequest} Face={props.Face} openChat={props.openChat}
            saveMember={props.saveMember} removeMember={props.removeMember} addRoutine={props.addRoutine}
            removeRoutine={props.removeRoutine} t={props.t} />
        </div>
        <aside className={css.side}>
          <CrewLearning useLearning={props.useLearning} refreshLearning={props.refreshLearning} decide={props.decide}
            nameOf={props.nameOf} t={props.t} />
        </aside>
      </div>
    </div>
  )
}

/**
 * The account connections, then Slack.
 * @param props - connection state, actions and copy.
 * @returns the section.
 */
export function ConnectionsSection(props: InjectFace<ConnectionsSectionInjected> & PropsLocale<'crew'>) {
  return (
    <div className={css.page}>
      <p className={css.lead}>{props.t('hub.connectionsLead')}</p>
      <div className={css.stack}>
        <CrewConnections useConnections={props.useConnections} refresh={props.refresh} save={props.save} remove={props.remove}
          connectGoogle={props.connectGoogle} disconnectGoogle={props.disconnectGoogle} openUrl={props.openUrl} t={props.t} />
        <CrewSlack useConnections={props.useConnections} slackStatus={props.slackStatus} slackReconnect={props.slackReconnect}
          slackDecide={props.slackDecide} save={props.save} remove={props.remove} nameOf={props.nameOf} t={props.t} />
      </div>
    </div>
  )
}
