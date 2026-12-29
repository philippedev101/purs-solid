module Test.LazyOne where

import Prelude

import Solid.Reactivity as R
import Solid.Setup (Setup)
import Solid.Signal (Accessor)

make :: Accessor (Array Int) -> Setup (Accessor (Array Int))
make source = do
  xs <- {- 🪐 -}  R.createMemoWith { name: "filtered" } source
  pure xs
