package ru.genesis.calendar.ui

import android.animation.ValueAnimator
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection

@Composable
internal fun WorkspacePageTransition(secondPage: Boolean, modifier: Modifier = Modifier,
    content: @Composable (Boolean) -> Unit) {
    val flow = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1 else 1
    AnimatedContent(targetState = secondPage, modifier = modifier.clipToBounds(), transitionSpec = {
        if (!ValueAnimator.areAnimatorsEnabled()) EnterTransition.None togetherWith ExitTransition.None
        else {
            val direction = if (targetState) flow else -flow
            (slideInHorizontally(tween(270)) { it / 4 * direction } + fadeIn(tween(230))) togetherWith
                (slideOutHorizontally(tween(270)) { -it / 4 * direction } + fadeOut(tween(180)))
        }
    }, label = "workspace-page") { page -> content(page) }
}
